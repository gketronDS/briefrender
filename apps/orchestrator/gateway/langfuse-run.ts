// One traced run: the Langfuse exporter, the handler that shows each planning step, and
// the wrapper that shows each model request under its step.
//
// Everything the tracing libraries could otherwise take from the environment, and that
// decides where data goes, whether it is sent, how long the end of a run takes or what is
// printed, is set here on purpose.
import type { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import { LogLevel, configureGlobalLogger } from '@langfuse/core';
import { CallbackHandler } from '@langfuse/langchain';
import { LangfuseSpanProcessor } from '@langfuse/otel';
import { createObservationAttributes, setLangfuseTracerProvider } from '@langfuse/tracing';
import { ROOT_CONTEXT, trace } from '@opentelemetry/api';
import type { Context } from '@opentelemetry/api';
import { AlwaysOnSampler, NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import type { ReadableSpan, Span, SpanExporter, SpanProcessor } from '@opentelemetry/sdk-trace-node';
import { PlanError } from '../director/plan-errors.ts';
import { CountingExporter, createLangfuseExporter } from './langfuse-exporter.ts';
import { OPT_OUT_HINT } from './langfuse-setup.ts';
import type { LangfuseSettings } from './langfuse-setup.ts';
import { GatewayError } from './model-gateway.ts';
import type { ModelGateway } from './model-gateway.ts';
import { SPAN_ATTRIBUTE, withTracing } from './tracing.ts';

// What the plan command needs to trace its run.
export interface RunTracing {
  // Printed when the run starts: where the traces go, whether they carry
  // content, and how to turn tracking off.
  startLine: string;
  // For runDirector: shows the graph and its steps.
  callbacks: BaseCallbackHandler[];
  traceGateway(gateway: ModelGateway): ModelGateway;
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
  // How batches are packed for another service.
  'OTEL_EXPORTER_OTLP_COMPRESSION',
  'OTEL_EXPORTER_OTLP_TRACES_COMPRESSION',
  // Extra headers, often another service's key, that would go to the Langfuse server.
  'OTEL_EXPORTER_OTLP_HEADERS',
  'OTEL_EXPORTER_OTLP_TRACES_HEADERS',
  // Another service's certificate files. A root certificate replaces the usual list, so an
  // https Langfuse server would no longer be trusted. NODE_EXTRA_CA_CERTS still works.
  'OTEL_EXPORTER_OTLP_CERTIFICATE',
  'OTEL_EXPORTER_OTLP_TRACES_CERTIFICATE',
  'OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE',
  'OTEL_EXPORTER_OTLP_TRACES_CLIENT_CERTIFICATE',
  'OTEL_EXPORTER_OTLP_CLIENT_KEY',
  'OTEL_EXPORTER_OTLP_TRACES_CLIENT_KEY',
];

// Names the spans made for model requests, which tells them apart from the step spans.
const REQUEST_TRACER_NAME = 'briefrender-gateway';

const HIDDEN_LANGGRAPH_TAG = 'langsmith:hidden';

export function startLangfuseRun(settings: LangfuseSettings, exporter?: SpanExporter): LangfuseRun {
  // At its debug level, which LANGFUSE_DEBUG can turn on, the library prints the public key
  // and every span to the terminal.
  configureGlobalLogger({ level: LogLevel.ERROR });

  const runSpans = new RunSpanProcessor();
  const createExporter = () => new CountingExporter(exporter ?? createLangfuseExporter(settings));
  const countingExporter = withVariablesHidden(VARIABLES_WITHOUT_AN_OPTION, createExporter);
  const createLangfuseProcessor = () =>
    new LangfuseSpanProcessor({
      baseUrl: settings.baseUrl,
      publicKey: settings.publicKey,
      secretKey: settings.secretKey,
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
    traceGateway: (gateway) =>
      withTracing(gateway, provider.getTracer(REQUEST_TRACER_NAME), {
        includeContent: settings.includeContent,
        parentContext: () => runSpans.currentStepContext(),
      }),
    finish,
  };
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

  onStart(span: Span): void {
    this.#openSpans.set(span.spanContext().spanId, span);
  }

  onEnd(span: ReadableSpan): void {
    this.#openSpans.delete(span.spanContext().spanId);
    this.endedCount += 1;
    if (isRequestSpan(span)) {
      describeForLangfuse(span);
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
      from_cache: attributes[SPAN_ATTRIBUTE.fromCache],
      outcome: attributes[SPAN_ATTRIBUTE.outcome],
    },
  });
  Object.assign(attributes, described);
  // Now Langfuse's input and output; sent once, not twice.
  delete attributes[SPAN_ATTRIBUTE.prompt];
  delete attributes[SPAN_ATTRIBUTE.reply];
}
