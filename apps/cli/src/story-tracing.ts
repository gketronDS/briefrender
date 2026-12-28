// The tracking of one story run, for story-folder.ts: what stops the run before anything is sent,
// the start of its trace, and its end.
import type { SpanExporter } from '@opentelemetry/sdk-trace-node';
import type { ExperimentAttempt, StoryRun, StoryTracing } from '../../orchestrator/gateway/langfuse-run.ts';
import { NOT_RECORDED_LINE, findStoreRefusal, isRecorded, readTracingSettings, startStoryTracing } from '../../orchestrator/gateway/langfuse-setup.ts';
import type { TracingDecision } from '../../orchestrator/gateway/langfuse-setup.ts';
import type { StoryEnding } from '../../orchestrator/story/story-facts.ts';
import { RECORDING_NOT_STARTED, forgetWrittenTrace, readAttemptForRun, rememberWrittenTrace, runFactsOf } from './experiment-files.ts';
import { refusal } from './story-files.ts';
import type { StoryMode, StoryRefusal } from './story-results.ts';
import { readTrackingChoice } from './tracking-choice.ts';

export interface StoryTracingPlan {
  decision: TracingDecision;
  // Null for an ordinary run.
  experimentAttempt: ExperimentAttempt | null;
}

export interface StoryRecording {
  // Null when the run is not recorded.
  tracing: StoryTracing | null;
  // Lines for the person who started the run.
  notes: string[];
  // Ends the trace and names it for the program that runs an experiment. Returns the sentence that
  // says why the name could not be written, or null.
  finish(ending: StoryEnding): Promise<string | null>;
  // Sends or saves the trace, once, after finish(). Waits at most 10 seconds and never rejects.
  // Returns the sentence that says what did not arrive, or null.
  send(): Promise<string | null>;
}

const NOT_RECORDED_ERROR = 'The trace of this run is not recorded, because of an error in this program. The run itself is not affected.';

// Called under the story lock, before anything is sent, so that an old trace file cannot be taken for
// this run's.
export async function planStoryTracing(folder: string, mode: StoryMode, env: Readonly<Record<string, string | undefined>>): Promise<StoryTracingPlan | StoryRefusal> {
  const decision = readTracingSettings(env, await readTrackingChoice(env));
  if (decision.kind === 'refused') {
    return refusal('not_set_up', decision.refusal.message);
  }
  const storeRefusal = await findStoreRefusal(decision);
  if (storeRefusal !== null) {
    return refusal('not_set_up', storeRefusal.message);
  }
  const reading = await readAttemptForRun(folder, mode.kind === 'paid');
  if (reading.kind === 'problem') {
    return refusal('not_set_up', reading.message);
  }
  if (reading.kind === 'none') {
    return { decision, experimentAttempt: null };
  }
  const oldTraceRefusal = await forgetWrittenTrace(folder);
  return oldTraceRefusal === null ? { decision, experimentAttempt: reading.attempt } : refusal('cannot_write', oldTraceRefusal);
}

// Never rejects. A problem in tracing does not stop a story, with one exception: a real attempt of an
// experiment that nobody could find in Langfuse is wasted money, and by now nothing was sent.
export async function startStoryRecording(folder: string, mode: StoryMode, { decision, experimentAttempt }: StoryTracingPlan, exporter?: SpanExporter): Promise<StoryRecording | StoryRefusal> {
  if (!isRecorded(decision)) {
    return notRecorded(decision.kind === 'not-set-up' ? [NOT_RECORDED_LINE] : []);
  }
  const runKind = mode.kind === 'paid' ? 'paid' : 'stand-in';
  try {
    const run = await startStoryTracing(decision, exporter, () => runFactsOf(folder, runKind, experimentAttempt));
    return run === null ? notRecorded([]) : recordingOf(folder, run);
  } catch {
    const isRealAttempt = experimentAttempt?.kind === 'real';
    return isRealAttempt ? refusal('not_set_up', RECORDING_NOT_STARTED) : notRecorded([NOT_RECORDED_ERROR]);
  }
}

function recordingOf(folder: string, run: StoryRun): StoryRecording {
  const tracing = run.traceStory();
  return {
    tracing,
    notes: [run.startLine],
    finish: async (ending) => {
      tracing.finish(ending);
      return rememberWrittenTrace(folder, run);
    },
    send: () => run.finish().catch(() => NOT_RECORDED_ERROR),
  };
}

function notRecorded(notes: string[]): StoryRecording {
  return { tracing: null, notes, finish: async () => null, send: async () => null };
}
