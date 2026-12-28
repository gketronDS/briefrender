// The tracking of one story run, for story-folder.ts: what stops the run before anything is sent,
// the start of its trace, and its end.
import type { SpanExporter } from '@opentelemetry/sdk-trace-node';
import type { ExperimentAttempt, RunTracing, StoryTracing } from '../../orchestrator/gateway/langfuse-run.ts';
import { NOT_RECORDED_LINE, findStoreRefusal, isRecorded, readTracingSettings, startTracing } from '../../orchestrator/gateway/langfuse-setup.ts';
import type { TracingDecision } from '../../orchestrator/gateway/langfuse-setup.ts';
import type { StoryEnding } from '../../orchestrator/story/story-facts.ts';
import { forgetWrittenTrace, readAttemptForRun, rememberWrittenTrace, runFactsOf } from './experiment-files.ts';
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
}

// langfuse-setup.ts knows of one traced run at a time in the whole process, and starting another
// ends the one before. A program that proposes several stories at once must not cut one's trace
// short with another's, so only the first of them is recorded.
let isStoryBeingRecorded = false;

const OTHER_STORY_LINE = 'Nothing is recorded about this run: another story is being recorded in this program at the same time.';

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

export async function startStoryRecording(folder: string, mode: StoryMode, { decision, experimentAttempt }: StoryTracingPlan, exporter?: SpanExporter): Promise<StoryRecording> {
  if (!isRecorded(decision)) {
    return notRecorded(decision.kind === 'not-set-up' ? [NOT_RECORDED_LINE] : []);
  }
  if (isStoryBeingRecorded) {
    return notRecorded([OTHER_STORY_LINE]);
  }
  isStoryBeingRecorded = true;
  let run: RunTracing | null = null;
  try {
    const runKind = mode.kind === 'paid' ? 'paid' : 'stand-in';
    run = await startTracing(decision, exporter, () => runFactsOf(folder, runKind, experimentAttempt));
  } finally {
    isStoryBeingRecorded = run !== null;
  }
  if (run === null) {
    return notRecorded([]);
  }
  const tracing = run.traceStory();
  const finish = async (ending: StoryEnding): Promise<string | null> => {
    tracing.finish(ending);
    isStoryBeingRecorded = false;
    return rememberWrittenTrace(folder, run);
  };
  return { tracing, notes: [run.startLine], finish };
}

function notRecorded(notes: string[]): StoryRecording {
  return { tracing: null, notes, finish: async () => null };
}
