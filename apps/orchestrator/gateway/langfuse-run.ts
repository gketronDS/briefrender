// One traced run: the Langfuse exporter, the handler that shows each planning step, and
// the wrapper that shows each model request under its step.
//
// Everything the tracing libraries could otherwise take from the environment, and that
// decides where data goes, whether it is sent, how long the end of a run takes or what is
// printed, is set here on purpose.
import { LangfuseOtelSpanAttributes, LogLevel, configureGlobalLogger, setLangfuseTraceIdInBaggage } from '@langfuse/core';
import { CallbackHandler } from '@langfuse/langchain';
import { LangfuseSpanProcessor } from '@langfuse/otel';
import { createObservationAttributes, setLangfuseTracerProvider } from '@langfuse/tracing';
import { ROOT_CONTEXT, TraceFlags, trace } from '@opentelemetry/api';
import type { Context, SpanContext } from '@opentelemetry/api';
import { defaultResource, resourceFromAttributes } from '@opentelemetry/resources';
import { AlwaysOnSampler, NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import type { ReadableSpan, Span, SpanExporter, SpanProcessor } from '@opentelemetry/sdk-trace-node';
import type { DirectorStep, DirectorTracing } from '../director/director-graph.ts';
import { PlanError } from '../director/plan-errors.ts';
import { checkedStepFacts } from '../director/step-facts.ts';
import { CountingExporter, NotRecordedError, createLangfuseExporter } from './langfuse-exporter.ts';
import { OPT_OUT_HINT } from './langfuse-setup.ts';
import type { LangfuseSettings } from './langfuse-setup.ts';
import { GatewayError } from './model-gateway.ts';
import type { ModelGateway, PromptTemplateRef } from './model-gateway.ts';
import { checkedOutcomeFacts, promptVersionFacts } from './outcome-facts.ts';
import type { OutcomeFacts, OutcomeName } from './outcome-facts.ts';
import { SPAN_ATTRIBUTE, withTracing } from './tracing.ts';

// What the plan command needs to trace its run. The part in DirectorTracing is for
// runDirector: it shows the graph, its steps and what each step did.
export interface RunTracing extends DirectorTracing {
  // Printed when the run starts: where the traces go, whether they carry
  // content, and how to turn tracking off.
  startLine: string;
  traceGateway(gateway: ModelGateway): ModelGateway;
  // What a later command needs to add to this run's trace; null before the graph has started.
  planTrace(): PlanTrace | null;
  // Adds one observation with numbers to the trace of an earlier plan run.
  recordOutcome<Name extends OutcomeName>(plan: PlanTrace, name: Name, facts: OutcomeFacts<Name>): void;
}

// What Langfuse can filter whole runs by. Both are written on every span of the run, because
// Langfuse filters only on what each span carries.
export interface RunFacts {
  environment: 'stand-in' | 'paid';
  // Groups the runs of one output folder; a random UUID.
  sessionId: string;
}

// Where a plan run's trace is, and what its later observations have in common with it.
export interface PlanTrace extends RunFacts {
  traceId: string;
  rootSpanId: string;
  // Each prompt the run used, once.
  prompts: PromptTemplateRef[];
}

export interface LangfuseRun extends RunTracing {
  // Ends whatever is unfinished and sends everything; see flushTracing.
  finish(): Promise<string | null>;
}

// The longest the end of a run may wait for its traces.
export const FLUSH_LIMIT_MS = 10_000;

// Spans wait in memory until this many have ended or this much time has passed (the
// library's defaults). A batch size of 0 or less makes it loop without end.
const SPANS_PER_BATCH = 512;
const BATCH_INTERVAL_SECONDS = 5;

// Variables the libraries read when they are set up and give no option to override. They
// are hidden for that moment, which leaves the libraries' own defaults.
const VARIABLES_WITHOUT_AN_OPTION = [
  // How many spans may wait in memory; 0 drops every one.
  'OTEL_BSP_MAX_QUEUE_SIZE',
  // How long to wait for a batch; too short a time reports a delivered batch as lost.
  'OTEL_BSP_EXPORT_TIMEOUT',
];

// Names the spans made for model requests, which tells them apart from the step spans.
const REQUEST_TRACER_NAME = 'briefrender-gateway';

const OUTCOME_TRACER_NAME = 'briefrender-outcome';

const HIDDEN_LANGGRAPH_TAG = 'langsmith:hidden';

export function startLangfuseRun(settings: LangfuseSettings, exporter?: SpanExporter, runFacts?: RunFacts): LangfuseRun {
  // At its debug level, which LANGFUSE_DEBUG can turn on, the library prints the public key
  // and every span to the terminal.
  configureGlobalLogger({ level: LogLevel.ERROR });

  const runSpans = new RunSpanProcessor(runFacts?.sessionId);
  const countingExporter = new CountingExporter(exporter ?? createLangfuseExporter(settings));
  const createLangfuseProcessor = () =>
    new LangfuseSpanProcessor({
      baseUrl: settings.baseUrl,
      publicKey: settings.publicKey,
      secretKey: settings.secretKey,
      // The library writes it on every span; without it LANGFUSE_TRACING_ENVIRONMENT would.
      environment: runFacts?.environment,
      flushAt: SPANS_PER_BATCH,
      flushInterval: BATCH_INTERVAL_SECONDS,
      // Media found in a prompt would be uploaded to an address the server chooses, which
      // may be a host the owner did not name.
      mediaUploadEnabled: false,
      // The provider below belongs to this run alone, so every span it makes is ours.
      shouldExportSpan: () => true,
      exporter: countingExporter,
    });
  const langfuseProcessor = withVariablesHidden(VARIABLES_WITHOUT_AN_OPTION, createLangfuseProcessor);
  // Order matters: runSpans writes the attributes Langfuse reads before the span is queued.
  const provider = new NodeTracerProvider({
    // The default service name holds the path Node was started from, and so perhaps a user name.
    resource: defaultResource().merge(resourceFromAttributes({ 'service.name': 'briefrender' })),
    // Without a sampler, OTEL_TRACES_SAMPLER decides, and could drop every span of a run that
    // has said it is traced.
    sampler: new AlwaysOnSampler(),
    // Likewise for the OTEL_…_LIMIT variables, which would cut attributes short or drop them.
    spanLimits: { attributeCountLimit: 128, attributeValueLengthLimit: Infinity },
    spanProcessors: [runSpans, langfuseProcessor],
  });
  // Not registered as the process-wide provider: another library that makes OpenTelemetry
  // spans must not have them sent along. Only Langfuse's handler is pointed at it.
  setLangfuseTracerProvider(provider);

  async function finish(): Promise<string | null> {
    runSpans.endUnfinished();
    // A failed last batch ends the shutdown early, so the batches still on their way are
    // waited for as well. Why a batch failed is remembered by the exporter.
    const everythingSent = provider
      .shutdown()
      .catch(() => {})
      .then(() => countingExporter.forceFlush());
    const endedInTime = await finishesInTime(everythingSent);
    setLangfuseTracerProvider(null);

    const { deliveredCount, lastFailure } = countingExporter;
    const lostCount = runSpans.endedCount - deliveredCount;
    if (lostCount === 0) {
      return null;
    }
    const reason = endedInTime || lastFailure !== undefined ? whyNotSent(lastFailure?.error) : 'no answer in time';
    return lostSentence(lostCount, runSpans.endedCount, `${settings.baseUrl} (${reason})`);
  }

  const contentWords = settings.includeContent ? 'included' : 'not included';
  return {
    startLine: `Tracing this run to ${settings.baseUrl} (prompt and reply text are ${contentWords}). ${OPT_OUT_HINT}`,
    callbacks: [new StepHandler()],
    recordStepFacts: (step, facts) => runSpans.addStepFacts(step, checkedStepFacts(step, facts)),
    traceGateway: (gateway) =>
      withTracing(gateway, provider.getTracer(REQUEST_TRACER_NAME), {
        includeContent: settings.includeContent,
        parentContext: () => runSpans.currentStepContext(),
      }),
    planTrace: () => {
      const { rootSpan } = runSpans;
      if (rootSpan === null || runFacts === undefined) {
        return null;
      }
      return { ...runFacts, traceId: rootSpan.traceId, rootSpanId: rootSpan.spanId, prompts: runSpans.usedPrompts() };
    },
    recordOutcome: (plan, name, facts) => {
      const metadata = { ...checkedOutcomeFacts(name, facts), ...promptVersionFacts(plan.prompts) };
      const attributes = createObservationAttributes('span', { metadata });
      provider.getTracer(OUTCOME_TRACER_NAME).startSpan(name, { attributes }, contextOfPlanRun(plan)).end();
    },
    finish,
  };
}

// The earlier run's root span as a parent, although that span ended in another process.
function contextOfPlanRun(plan: PlanTrace): Context {
  const parent = { traceId: plan.traceId, spanId: plan.rootSpanId, traceFlags: TraceFlags.SAMPLED, isRemote: true };
  const context = trace.setSpanContext(ROOT_CONTEXT, parent);
  // Langfuse's processor marks a span whose parent it has not seen as the root of the trace,
  // unless the context says that the trace has one already.
  return setLangfuseTraceIdInBaggage(context, plan.traceId);
}

// Calls `create` while the named environment variables are unset, then puts them back.
// `create` runs to its end without a pause, so no other code can see them missing.
function withVariablesHidden<Created>(names: readonly string[], create: () => Created): Created {
  const savedValues = names.map((name) => [name, process.env[name]] as const);
  for (const name of names) {
    delete process.env[name];
  }
  try {
    return create();
  } finally {
    for (const [name, value] of savedValues) {
      if (value !== undefined) {
        process.env[name] = value;
      }
    }
  }
}

// False when `sending` took longer than FLUSH_LIMIT_MS, so that a silent server cannot keep
// the command from ending. Never rejects.
async function finishesInTime(sending: Promise<void>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const outOfTime = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), FLUSH_LIMIT_MS);
  });
  const settled = sending.then(
    () => true,
    () => true,
  );
  const inTime = await Promise.race([settled, outOfTime]);
  clearTimeout(timer);
  return inTime;
}

function lostSentence(lostCount: number, totalCount: number, serverAndReason: string): string {
  const whatWasLost =
    lostCount === totalCount
      ? 'The trace of this run could not be sent to'
      : `The trace of this run is incomplete: ${lostCount} of its ${totalCount} records could not be sent to`;
  return `${whatWasLost} ${serverAndReason}. The run itself is not affected.`;
}

// The network error codes that mean no connection was made.
const UNREACHABLE_CODES: readonly unknown[] = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'];

// The exporter's error has as its `code` an HTTP status or a network error's name, or it has
// none (a busy server that stayed busy, a batch over the size limit). Its message is not
// shown: it can quote the server's answer.
function whyNotSent(error: unknown): string {
  if (error instanceof NotRecordedError) {
    return error.reason === 'rejected' ? 'the server rejected them' : 'the answer was not one a Langfuse server gives';
  }
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  if (typeof code === 'number') {
    return `HTTP ${code}`;
  }
  return UNREACHABLE_CODES.includes(code) ? 'the server could not be reached' : 'the batch could not be delivered';
}

// Shows the graph and each of its nodes as a step. Langfuse's handler would attach every
// node's input and output, which here is the whole deck again and again, and the text of
// any error. This one passes on neither, whether or not content capture is on: the prompts
// and replies are on the request spans.
class StepHandler extends CallbackHandler {
  // LangChain runs handlers in the background by default. Waited for instead, a step's span
  // exists before the step sends its first request, and has ended before the run returns.
  override awaitHandlers = true;

  #hiddenRunIds = new Set<string>();

  override async handleChainStart(...args: Parameters<CallbackHandler['handleChainStart']>): Promise<void> {
    const [chain, _inputs, runId, parentRunId, tags, metadata, runType, name] = args;
    // LangGraph's own bookkeeping step (__start__), which it asks tracers not to show.
    if (tags?.includes(HIDDEN_LANGGRAPH_TAG)) {
      this.#hiddenRunIds.add(runId);
      return;
    }
    await super.handleChainStart(chain, {}, runId, parentRunId, tags, metadata, runType, name);
  }

  override async handleChainEnd(_outputs: unknown, runId: string, parentRunId?: string): Promise<void> {
    if (this.#hiddenRunIds.delete(runId)) return;
    await super.handleChainEnd({}, runId, parentRunId);
  }

  override async handleChainError(error: unknown, runId: string, parentRunId?: string): Promise<void> {
    if (this.#hiddenRunIds.delete(runId)) return;
    const hasCode = error instanceof GatewayError || error instanceof PlanError;
    const errorCode = hasCode ? error.code : 'unexpected_error';
    await super.handleChainError(new Error(errorCode), runId, parentRunId);
  }
}

// Knows which spans of the run are open, and writes the attributes Langfuse reads onto the
// request spans.
class RunSpanProcessor implements SpanProcessor {
  // By span id, in the order they started.
  #openSpans = new Map<string, Span>();
  // How many spans have ended, and so should reach the server.
  endedCount = 0;
  // The graph's own span: the first of the run, with no parent.
  rootSpan: SpanContext | null = null;
  // The version of each prompt the run used, by prompt id.
  #promptVersions = new Map<string, string>();
  #sessionId: string | undefined;

  constructor(sessionId: string | undefined) {
    this.#sessionId = sessionId;
  }

  onStart(span: Span): void {
    if (this.#sessionId !== undefined) {
      // @langfuse/core has two names for it: the one its own library writes, and one it keeps
      // for compatibility. Both are set, so it does not matter which one a server reads.
      span.setAttribute(LangfuseOtelSpanAttributes.TRACE_SESSION_ID, this.#sessionId);
      span.setAttribute(LangfuseOtelSpanAttributes.TRACE_COMPAT_SESSION_ID, this.#sessionId);
    }
    this.#openSpans.set(span.spanContext().spanId, span);
    if (span.parentSpanContext === undefined) {
      this.rootSpan ??= span.spanContext();
    }
  }

  onEnd(span: ReadableSpan): void {
    this.#openSpans.delete(span.spanContext().spanId);
    this.endedCount += 1;
    if (isRequestSpan(span)) {
      this.#rememberPrompt(span);
      describeForLangfuse(span);
    }
  }

  usedPrompts(): PromptTemplateRef[] {
    return [...this.#promptVersions].map(([id, version]) => ({ id, version }));
  }

  #rememberPrompt(requestSpan: ReadableSpan): void {
    const id = requestSpan.attributes[SPAN_ATTRIBUTE.promptId];
    const version = requestSpan.attributes[SPAN_ATTRIBUTE.promptVersion];
    if (typeof id === 'string' && typeof version === 'string') {
      this.#promptVersions.set(id, version);
    }
  }

  // The step a new request belongs under. LangChain's callbacks cannot make a step's span
  // the active one inside the node, so it is looked up here: the graph runs its nodes one
  // after another, which makes the step that started last the one now running.
  currentStepContext(): Context {
    const openSteps = [...this.#openSpans.values()].filter((span) => !isRequestSpan(span));
    const currentStep = openSteps.at(-1);
    return currentStep === undefined ? ROOT_CONTEXT : trace.setSpan(ROOT_CONTEXT, currentStep);
  }

  // Written straight onto the step's open span, so that the handler which ends the step
  // still never sees anything the step produced. After an interruption the span may be
  // closed already; the facts then have nowhere to go.
  addStepFacts(step: DirectorStep, facts: Record<string, number>): void {
    const stepSpan = [...this.#openSpans.values()].find((span) => !isRequestSpan(span) && span.name === step);
    // One attribute per fact, because Langfuse filters on top-level metadata keys only.
    stepSpan?.setAttributes(createObservationAttributes('span', { metadata: facts }));
  }

  // An interrupted run leaves its steps and the requests in flight open, and an open span
  // is never sent. Children started last, so they are ended first.
  endUnfinished(): void {
    for (const span of [...this.#openSpans.values()].reverse()) {
      if (isRequestSpan(span)) {
        span.setAttribute(SPAN_ATTRIBUTE.outcome, 'unfinished');
      }
      span.setAttributes(
        createObservationAttributes('span', { level: 'WARNING', statusMessage: 'The run ended before this finished.' }),
      );
      span.end();
    }
  }

  async forceFlush(): Promise<void> {}

  async shutdown(): Promise<void> {}
}

function isRequestSpan(span: ReadableSpan): boolean {
  return span.instrumentationScope.name === REQUEST_TRACER_NAME;
}

// Langfuse shows a span as a model request, with its model, tokens and cost, when it
// carries Langfuse's own attributes. The cost is stated even when it is 0, because Langfuse
// would otherwise work one out from the model and tokens, also for a reply from the cache.
function describeForLangfuse(span: ReadableSpan): void {
  const attributes = span.attributes;
  const inputTokens = attributes[SPAN_ATTRIBUTE.inputTokens];
  const outputTokens = attributes[SPAN_ATTRIBUTE.outputTokens];
  const costUsd = attributes[SPAN_ATTRIBUTE.costUsd];
  const errorCode = attributes[SPAN_ATTRIBUTE.errorCode];

  const described = createObservationAttributes('generation', {
    model: String(attributes[SPAN_ATTRIBUTE.model]),
    modelParameters: { max_tokens: Number(attributes[SPAN_ATTRIBUTE.maxTokens]) },
    usageDetails:
      typeof inputTokens === 'number' && typeof outputTokens === 'number'
        ? { input: inputTokens, output: outputTokens }
        : undefined,
    costDetails: typeof costUsd === 'number' ? { total: costUsd } : undefined,
    level: errorCode === undefined ? undefined : 'ERROR',
    statusMessage: errorCode === undefined ? undefined : String(errorCode),
    input: attributes[SPAN_ATTRIBUTE.prompt],
    output: attributes[SPAN_ATTRIBUTE.reply],
    metadata: {
      gateway: attributes[SPAN_ATTRIBUTE.gateway],
      stage: attributes[SPAN_ATTRIBUTE.stage],
      label: attributes[SPAN_ATTRIBUTE.label],
      prompt_id: attributes[SPAN_ATTRIBUTE.promptId],
      prompt_version: attributes[SPAN_ATTRIBUTE.promptVersion],
      from_cache: attributes[SPAN_ATTRIBUTE.fromCache],
      outcome: attributes[SPAN_ATTRIBUTE.outcome],
    },
  });
  Object.assign(attributes, described);
  // Now Langfuse's input and output; sent once, not twice.
  delete attributes[SPAN_ATTRIBUTE.prompt];
  delete attributes[SPAN_ATTRIBUTE.reply];
}
