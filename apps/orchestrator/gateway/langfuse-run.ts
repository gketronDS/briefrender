// One traced run: the Langfuse exporter, the handler that shows each planning step, and
// the wrapper that shows each model request under its step.
//
// Everything the tracing libraries could otherwise take from the environment, and that
// decides where data goes, what is in it, whether it is sent, how long the end of a run
// takes or what is printed, is set or hidden here on purpose.
import { randomUUID } from 'node:crypto';
import { LangfuseOtelSpanAttributes, LogLevel, configureGlobalLogger, setLangfuseTraceIdInBaggage } from '@langfuse/core';
import { CallbackHandler } from '@langfuse/langchain';
import { LangfuseSpanProcessor } from '@langfuse/otel';
import { createObservationAttributes, setLangfuseTracerProvider } from '@langfuse/tracing';
import { ROOT_CONTEXT, TraceFlags, trace } from '@opentelemetry/api';
import type { Context, SpanContext } from '@opentelemetry/api';
import { defaultResource, resourceFromAttributes } from '@opentelemetry/resources';
import { AlwaysOnSampler, NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import type { ReadableSpan, Span, SpanExporter, SpanProcessor } from '@opentelemetry/sdk-trace-node';
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import type { DirectorStep, DirectorTracing } from '../director/director-graph.ts';
import { PlanError } from '../director/plan-errors.ts';
import { checkedStepFacts } from '../director/step-facts.ts';
import { TextPermission } from '../evaluation/text-permission.ts';
import { checkedStoryFacts } from '../story/story-facts.ts';
import type { StoryEnding } from '../story/story-facts.ts';
import { createSavingExporter } from '../trace-store/saving-exporter.ts';
import { TraceStoreError } from '../trace-store/trace-store.ts';
import { CountingExporter, NotRecordedError, createLangfuseExporter } from './langfuse-exporter.ts';
import { OPT_OUT_HINT } from './langfuse-setup.ts';
import type { Recording } from './langfuse-setup.ts';
import { GatewayError } from './model-gateway.ts';
import type { ModelGateway, PromptTemplateRef } from './model-gateway.ts';
import { COMMAND_OF_OUTCOME, checkedOutcomeFacts, promptVersionFacts } from './outcome-facts.ts';
import type { OutcomeFacts, OutcomeName } from './outcome-facts.ts';
import { SPAN_ATTRIBUTE, withTracing } from './tracing.ts';
import { voiceRequestAttributes, voiceRunAttributes } from './voice-facts.ts';
import type { VoiceRunFacts } from './voice-facts.ts';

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
  // Adds a paid voice run and each request it sent: to the trace of an earlier plan run, or as a
  // trace of its own when `plan` is null.
  recordVoice(plan: PlanTrace | null, voiceRun: VoiceRunFacts): void;
}

// A story run on its own. It uses nothing that the whole process shares, so several can go on at
// once, also beside a plan or voice run.
export interface StoryRun extends Pick<RunTracing, 'startLine' | 'planTrace'> {
  // Starts the root of the story, which has no graph. Call it once, before the first request.
  traceStory(): StoryTracing;
  // Ends whatever is unfinished and sends everything, as flushTracing does for the other runs.
  finish(): Promise<string | null>;
}

export interface StoryTracing {
  // Puts every request under the story's root, also one that is sent after the root has ended.
  traceGateway(gateway: ModelGateway): ModelGateway;
  // Ends the root and writes on it how the run went.
  finish(ending: StoryEnding): void;
}

// What Langfuse can filter whole runs by. Both are written on every span of the run, because
// Langfuse filters only on what each span carries.
export interface RunFacts {
  environment: 'stand-in' | 'paid';
  // Groups the runs of one output folder; a random UUID.
  sessionId: string;
  // Only for a run that belongs to an experiment.
  experimentAttempt?: ExperimentAttempt;
}

// Which attempt of an experiment a run is. The names are those of experiment-attempt.json (see
// apps/cli/src/experiment-files.ts) and of the metadata in Langfuse. Names and numbers only, never
// text of a case.
export interface ExperimentAttempt {
  experiment_id: string;
  variant: 'baseline' | 'candidate';
  case_id: string;
  case_version: number;
  case_sha256: string;
  attempt: number;
  kind: 'real' | 'rehearsal';
}

// Where a plan run's trace is, and what its later observations have in common with it.
export interface PlanTrace extends RunFacts {
  traceId: string;
  rootSpanId: string;
  // Each prompt the run used, once.
  prompts: PromptTemplateRef[];
}

// The same for an evaluation. A type of its own, so that a plan run cannot pass for one.
export interface EvaluationFacts {
  environment: 'evaluation';
  // Groups the cases of one evaluation; a random UUID.
  sessionId: string;
}

// What the evaluation command needs instead: one trace per case. It has no way to trace
// anything else, and the plan command has no way to trace a case.
export interface EvaluationTracing {
  // `permission` decides whether the case's prompts and replies are recorded; null means no.
  // The BRIEFRENDER_TRACE_CONTENT setting plays no part.
  traceCase(facts: CaseFacts, permission: TextPermission | null): Promise<CaseTracing>;
}

// Names and versions from the dataset's files; never text.
export interface CaseFacts {
  datasetId: string;
  datasetVersion: number;
  caseId: string;
  caseVersion: number;
  // The checks cannot notice the error that the case is about, so passing them is not enough.
  needsHumanReader: boolean;
}

export interface CaseTracing extends DirectorTracing {
  traceGateway(gateway: ModelGateway): ModelGateway;
  // Ends the case's trace and writes on its root how the case went.
  finish(ending: CaseEnding): Promise<void>;
}

// `checks` says for each check whether it passed. Why one failed stays out: it quotes text.
export type CaseEnding =
  | { status: 'checked'; checks: Readonly<Record<string, boolean>> }
  | { status: 'could_not_run'; code: string };

export interface LangfuseRun extends RunTracing, EvaluationTracing {
  // Ends whatever is unfinished and sends everything; see flushTracing.
  finish(): Promise<string | null>;
}

// The longest the end of a run may wait for its traces.
export const FLUSH_LIMIT_MS = 10_000;

// Spans wait in memory until this many have ended or this much time has passed (the
// library's defaults). A batch size of 0 or less makes it loop without end.
const SPANS_PER_BATCH = 512;
const BATCH_INTERVAL_SECONDS = 5;

// Variables the libraries read when they are set up, and that no option given below always
// overrides. They are hidden for that moment, which leaves the libraries' own defaults.
const HIDDEN_VARIABLES = [
  // Text the library would write on every span. It is meant for another program's traces, and
  // may name a person, a customer or a branch.
  'LANGFUSE_RELEASE',
  'LANGFUSE_TRACING_ENVIRONMENT',
  // How many spans may wait in memory; 0 drops every one.
  'OTEL_BSP_MAX_QUEUE_SIZE',
  // How long to wait for a batch; too short a time reports a delivered batch as lost.
  'OTEL_BSP_EXPORT_TIMEOUT',
];

// Names the spans made for model requests, which tells them apart from the step spans.
const REQUEST_TRACER_NAME = 'briefrender-gateway';

const OUTCOME_TRACER_NAME = 'briefrender-outcome';

// What a trace calls the whole of one evaluation case. The plan is a step under it.
const CASE_SPAN_NAME = 'briefrender.evaluation_case';

const STORY_TRACER_NAME = 'briefrender-story';

const HIDDEN_LANGGRAPH_TAG = 'langsmith:hidden';

// What Langfuse's library is told when the records are saved: there is no server. Left out, it
// would take these from the environment, or name Langfuse's cloud. It sends nothing itself.
const NO_SERVER = { baseUrl: '', publicKey: '', secretKey: '' };

// Langfuse's handler, which shows the graph of a plan run or an evaluation case, finds the provider
// in one place for the whole process. So only one such run can go on at a time.
export function startLangfuseRun(recording: Recording, exporter?: SpanExporter, runFacts?: RunFacts | EvaluationFacts, codeVersion: string | null = null): LangfuseRun {
  const { provider, run } = createRun(recording, exporter, runFacts, codeVersion);
  // Not registered as the process-wide provider of OpenTelemetry: another library that makes
  // spans must not have them sent along. Only Langfuse's handler is pointed at it.
  setLangfuseTracerProvider(provider);
  return {
    ...run,
    finish: async () => {
      const problem = await run.finish();
      setLangfuseTracerProvider(null);
      return problem;
    },
  };
}

// A story makes its spans itself, so Langfuse's handler is left as it is.
export function startStoryRun(recording: Recording, exporter?: SpanExporter, runFacts?: RunFacts, codeVersion: string | null = null): StoryRun {
  const { startLine, planTrace, traceStory, finish } = createRun(recording, exporter, runFacts, codeVersion).run;
  return { startLine, planTrace, traceStory, finish };
}

interface CreatedRun {
  provider: NodeTracerProvider;
  run: LangfuseRun & StoryRun;
}

// Nothing here may change what another run in this process uses. The one setting for the whole
// process is the log level, which is the same for every run.
function createRun(recording: Recording, exporter: SpanExporter | undefined, runFacts: RunFacts | EvaluationFacts | undefined, codeVersion: string | null): CreatedRun {
  // At its debug level, which LANGFUSE_DEBUG can turn on, the library prints the public key
  // and every span to the terminal.
  configureGlobalLogger({ level: LogLevel.ERROR });

  const experimentAttempt = runFacts?.environment === 'evaluation' ? undefined : runFacts?.experimentAttempt;
  const experimentLabels = experimentAttempt === undefined ? {} : experimentAttributes(experimentAttempt);
  const runSpans = new RunSpanProcessor(runFacts?.sessionId, codeVersion, experimentLabels);
  const countingExporter = new CountingExporter(exporter ?? createExporter(recording));
  const server = recording.kind === 'on' ? recording.settings : NO_SERVER;
  const includeContent = recording.kind === 'on' ? recording.settings.includeContent : recording.includeContent;
  const createLangfuseProcessor = () =>
    new LangfuseSpanProcessor({
      baseUrl: server.baseUrl,
      publicKey: server.publicKey,
      secretKey: server.secretKey,
      // The library writes it on every span.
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
  const langfuseProcessor = withVariablesHidden(HIDDEN_VARIABLES, createLangfuseProcessor);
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

  // Set once something was recorded after a command's own work; nothing else is recorded then.
  let lateRecord: OutcomeName | 'briefrender.voice' | null = null;

  async function finish(): Promise<string | null> {
    runSpans.endUnfinished();
    // Counted now: a stopped story may still try to send, and what it does from here on is no
    // longer part of the trace.
    const recordCount = runSpans.endedCount;
    // A failed last batch ends the shutdown early, so the batches still on their way are
    // waited for as well. Why a batch failed is remembered by the exporter.
    const everythingSent = provider
      .shutdown()
      .catch(() => {})
      .then(() => countingExporter.forceFlush());
    const endedInTime = await finishesInTime(everythingSent);

    const { deliveredCount, lastFailure } = countingExporter;
    const lostCount = recordCount - deliveredCount;
    // Below 0 when a late record still got into the last batch.
    if (lostCount <= 0) {
      return null;
    }
    const isTimeUp = !endedInTime && lastFailure === undefined;
    const whatHappened =
      recording.kind === 'on'
        ? `sent to ${recording.settings.baseUrl} (${isTimeUp ? 'no answer in time' : whyNotSent(lastFailure?.error)}).`
        : `saved. ${isTimeUp ? `The trace storage ${recording.store.address} did not answer in time.` : whyNotSaved(lastFailure?.error)}`;
    if (lateRecord === null) {
      return lostSentence(lostCount, recordCount, whatHappened);
    }
    return lateRecord === 'briefrender.voice'
      ? lostVoiceCostSentence(lostCount, recordCount, whatHappened)
      : lostCountsSentence(COMMAND_OF_OUTCOME[lateRecord], whatHappened);
  }

  const traceRequests = (gateway: ModelGateway, includeContent: boolean, parentContext = () => runSpans.currentStepContext()) =>
    withTracing(gateway, provider.getTracer(REQUEST_TRACER_NAME), { includeContent, parentContext });
  const recordStepFacts: DirectorTracing['recordStepFacts'] = (step, facts) =>
    runSpans.addMetadata(step, checkedStepFacts(step, facts));

  async function traceCase(facts: CaseFacts, permission: TextPermission | null): Promise<CaseTracing> {
    const includeContent = TextPermission.covers(permission, facts.caseId);
    const caseHandler = new CaseHandler();
    await caseHandler.startCase(facts);
    return {
      callbacks: [caseHandler],
      recordStepFacts,
      traceGateway: (gateway) => traceRequests(gateway, includeContent),
      finish: async (ending) => {
        const checks = ending.status === 'checked' ? ending.checks : {};
        runSpans.addMetadata(CASE_SPAN_NAME, { ...checks, could_not_run: ending.status === 'could_not_run' });
        await caseHandler.endCase(ending.status === 'could_not_run' ? ending.code : null);
        await makeRoomForNextCase();
      },
    };
  }

  function traceStory(): StoryTracing {
    const root = provider.getTracer(STORY_TRACER_NAME).startSpan('briefrender.story', {}, ROOT_CONTEXT);
    const { traceId, spanId } = root.spanContext();
    // Fixed, and not looked up at each request: a stopped run ends its root while the proposal may
    // still try to send.
    const underRoot = contextUnder(traceId, spanId);
    return {
      traceGateway: (gateway) => traceRequests(gateway, includeContent, () => underRoot),
      finish: (ending) => {
        const description =
          ending.status === 'proposed'
            ? { metadata: checkedStoryFacts(ending.facts) }
            : { level: 'ERROR' as const, statusMessage: ending.code };
        root.setAttributes(createObservationAttributes('span', description));
        root.end();
      },
    };
  }

  // Cases answered by the stand-in take milliseconds, so a large dataset could make records
  // faster than they are sent, and what does not fit in the queue is lost.
  let endedAtLastFlush = 0;
  async function makeRoomForNextCase(): Promise<void> {
    if (runSpans.endedCount - endedAtLastFlush >= SPANS_PER_BATCH) {
      endedAtLastFlush = runSpans.endedCount;
      await finishesInTime(provider.forceFlush());
    }
  }

  const whatIsDone = recording.kind === 'on' ? `Tracing this run to ${recording.settings.baseUrl}` : `Saving the trace of this run to ${recording.store.address}`;
  const contentWords = includeContent ? 'included' : 'not included';
  const run: LangfuseRun & StoryRun = {
    startLine: printableSentence(`${whatIsDone} (prompt and reply text are ${contentWords}). ${OPT_OUT_HINT}`),
    callbacks: [new StepHandler()],
    recordStepFacts,
    traceGateway: (gateway) => traceRequests(gateway, includeContent),
    traceStory,
    traceCase,
    planTrace: () => {
      const { rootSpan } = runSpans;
      if (rootSpan === null || runFacts === undefined || runFacts.environment === 'evaluation') {
        return null;
      }
      return { ...runFacts, traceId: rootSpan.traceId, rootSpanId: rootSpan.spanId, prompts: runSpans.usedPrompts() };
    },
    recordOutcome: (plan, name, facts) => {
      lateRecord = name;
      const metadata = { ...checkedOutcomeFacts(name, facts), ...promptVersionFacts(plan.prompts) };
      const attributes = createObservationAttributes('span', { metadata });
      provider.getTracer(OUTCOME_TRACER_NAME).startSpan(name, { attributes }, contextOfPlanRun(plan)).end();
    },
    recordVoice: (plan, voiceRun) => {
      lateRecord = 'briefrender.voice';
      const tracer = provider.getTracer(OUTCOME_TRACER_NAME);
      const parentContext = plan === null ? ROOT_CONTEXT : contextOfPlanRun(plan);
      const runOptions = { attributes: voiceRunAttributes(voiceRun), startTime: voiceRun.startedAt };
      const runSpan = tracer.startSpan('briefrender.voice', runOptions, parentContext);
      const requestContext = trace.setSpan(parentContext, runSpan);
      for (const request of voiceRun.requests) {
        const requestOptions = { attributes: voiceRequestAttributes(voiceRun, request), startTime: request.sentAt };
        tracer.startSpan('briefrender.voice_request', requestOptions, requestContext).end(request.endedAt);
      }
      runSpan.end(voiceRun.endedAt);
    },
    finish,
  };
  return { provider, run };
}

// The earlier run's root span as a parent, although that span ended in another process.
function contextOfPlanRun(plan: PlanTrace): Context {
  return contextUnder(plan.traceId, plan.rootSpanId, true);
}

// `isRemote` says that the parent was made by another process.
function contextUnder(traceId: string, spanId: string, isRemote = false): Context {
  const parent = { traceId, spanId, traceFlags: TraceFlags.SAMPLED, isRemote };
  const context = trace.setSpanContext(ROOT_CONTEXT, parent);
  // Langfuse's processor marks a span whose parent it has not seen as the root of the trace,
  // unless the context says that the trace has one already.
  return setLangfuseTraceIdInBaggage(context, traceId);
}

function createExporter(recording: Recording): SpanExporter {
  return recording.kind === 'on' ? createLangfuseExporter(recording.settings) : createSavingExporter(recording.store);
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

// `whatHappened` follows "could not be". It may hold the path of a folder, so it is made printable.
function lostSentence(lostCount: number, totalCount: number, whatHappened: string): string {
  const whatWasLost =
    lostCount === totalCount
      ? 'The trace of this run could not be'
      : `The trace of this run is incomplete: ${lostCount} of its ${totalCount} records could not be`;
  return printableSentence(`${whatWasLost} ${whatHappened} The run itself is not affected.`);
}

// The same for a command that added only its counts, in one record, to the trace of an earlier run.
// That trace itself is not lost.
function lostCountsSentence(command: string, whatHappened: string): string {
  return printableSentence(`The counts of this ${command} could not be ${whatHappened} The ${command} itself is not affected.`);
}

// The same for a paid voice run. Without this line the trace's total would look complete.
function lostVoiceCostSentence(lostCount: number, totalCount: number, whatHappened: string): string {
  const whatWasLost =
    lostCount === totalCount
      ? 'The cost of this voice run is missing from the trace: its records could not be'
      : `The cost of this voice run is incomplete in the trace: ${lostCount} of its ${totalCount} records could not be`;
  return printableSentence(`${whatWasLost} ${whatHappened} The voice run itself is not affected.`);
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

// The storage's errors are whole sentences that never quote its answer or a key.
function whyNotSaved(error: unknown): string {
  return error instanceof TraceStoreError ? error.message : 'Some records could not be written to the trace storage.';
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
    await this.endWithCode(hasCode ? error.code : 'unexpected_error', runId, parentRunId);
  }

  protected async endWithCode(errorCode: string, runId: string, parentRunId?: string): Promise<void> {
    await super.handleChainError(new Error(errorCode), runId, parentRunId);
  }
}

// Puts the graph of one evaluation case under a root of the case's own, which is still open when
// the plan is done, so that the outcomes of the checks can be written on it. The case is told to
// Langfuse's handler as if it were a chain that starts the graph.
class CaseHandler extends StepHandler {
  #caseRunId = randomUUID();

  async startCase(facts: CaseFacts): Promise<void> {
    const metadata = {
      dataset_id: facts.datasetId,
      dataset_version: facts.datasetVersion,
      case_id: facts.caseId,
      case_version: facts.caseVersion,
      needs_human_reader: facts.needsHumanReader,
    };
    // What LangChain passes for something it cannot describe; the handler uses the name alone.
    const chain = { lc: 1, type: 'not_implemented' as const, id: [CASE_SPAN_NAME] };
    await super.handleChainStart(chain, {}, this.#caseRunId, undefined, undefined, metadata, undefined, CASE_SPAN_NAME);
  }

  // `errorCode` is null when the case ran to its end.
  async endCase(errorCode: string | null): Promise<void> {
    if (errorCode === null) {
      await super.handleChainEnd({}, this.#caseRunId);
    } else {
      await this.endWithCode(errorCode, this.#caseRunId);
    }
  }

  override async handleChainStart(...args: Parameters<CallbackHandler['handleChainStart']>): Promise<void> {
    const [chain, inputs, runId, parentRunId, ...rest] = args;
    await super.handleChainStart(chain, inputs, runId, parentRunId ?? this.#caseRunId, ...rest);
  }
}

// The labels as metadata of the whole trace. Each is named here, so nothing else can reach the
// trace. Langfuse's library writes metadata as JSON text, one attribute per key, and leaves out a
// value of more than 200 characters; the longest here has 82.
function experimentAttributes(attempt: ExperimentAttempt): Record<string, string> {
  const { experiment_id, variant, case_id, case_version, case_sha256, attempt: attemptNumber, kind } = attempt;
  const labels = { experiment_id, variant, case_id, case_version, case_sha256, attempt: attemptNumber, kind };
  const attributes = Object.entries(labels).map(([key, value]) => [`${LangfuseOtelSpanAttributes.TRACE_METADATA}.${key}`, JSON.stringify(value)]);
  return Object.fromEntries(attributes);
}

// Knows which spans of the run are open, and writes the attributes Langfuse reads onto the
// request spans.
class RunSpanProcessor implements SpanProcessor {
  // By span id, in the order they started.
  #openSpans = new Map<string, Span>();
  // How many spans have ended, and so should reach the server.
  endedCount = 0;
  // The span of the graph or the story: the first of the run, with no parent.
  rootSpan: SpanContext | null = null;
  // The version of each prompt the run used, by prompt id.
  #promptVersions = new Map<string, string>();
  #sessionId: string | undefined;
  #codeVersion: string | null;
  #experimentLabels: Record<string, string>;

  constructor(sessionId: string | undefined, codeVersion: string | null, experimentLabels: Record<string, string>) {
    this.#sessionId = sessionId;
    this.#codeVersion = codeVersion;
    this.#experimentLabels = experimentLabels;
  }

  onStart(span: Span): void {
    if (this.#sessionId !== undefined) {
      // @langfuse/core has two names for it: the one its own library writes, and one it keeps
      // for compatibility. Both are set, so it does not matter which one a server reads.
      span.setAttribute(LangfuseOtelSpanAttributes.TRACE_SESSION_ID, this.#sessionId);
      span.setAttribute(LangfuseOtelSpanAttributes.TRACE_COMPAT_SESSION_ID, this.#sessionId);
    }
    if (this.#codeVersion !== null) {
      // Langfuse's own field for the version of the program. The libraries leave it empty.
      span.setAttribute(LangfuseOtelSpanAttributes.VERSION, this.#codeVersion);
    }
    // Trace metadata has one name only, unlike the session.
    span.setAttributes(this.#experimentLabels);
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

  // Written straight onto the open span of a step (or of a case), so that the handler which
  // ends it still never sees anything it produced. After an interruption the span may be
  // closed already; the facts then have nowhere to go.
  addMetadata(spanName: DirectorStep | typeof CASE_SPAN_NAME, facts: Record<string, number | boolean>): void {
    const openSpan = [...this.#openSpans.values()].find((span) => !isRequestSpan(span) && span.name === spanName);
    // One attribute per fact, because Langfuse filters on top-level metadata keys only.
    openSpan?.setAttributes(createObservationAttributes('span', { metadata: facts }));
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
