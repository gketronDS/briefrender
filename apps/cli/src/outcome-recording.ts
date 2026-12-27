// Adds to the trace of the plan run that wrote a draft: `check` what its word matching found,
// `render` how much of the narration a person changed. Counts only.
//
// The choice about tracking is the same one `plan` follows, but here nothing about tracking may
// stop the command, change its exit code or its files. So nothing in this file throws, and a
// setting that would stop a plan run costs one line. main.ts sends what was recorded.
import type { SpanExporter } from '@opentelemetry/sdk-trace-node';
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { compareWithDraft } from '../../orchestrator/director/draft-comparison.ts';
import { splitSentences } from '../../orchestrator/director/python-text.ts';
import { codeVersion } from '../../orchestrator/gateway/code-version.ts';
import { OPT_OUT_HINT, findStoreRefusal, isRecorded, readTracingSettings, startTracing } from '../../orchestrator/gateway/langfuse-setup.ts';
import type { TracingDecision, TracingRefusal } from '../../orchestrator/gateway/langfuse-setup.ts';
import { COMMAND_OF_OUTCOME } from '../../orchestrator/gateway/outcome-facts.ts';
import type { RunFacts, RunTracing } from '../../orchestrator/gateway/langfuse-run.ts';
import type { OutcomeFacts, OutcomeName } from '../../orchestrator/gateway/outcome-facts.ts';
import type { CheckedPlan } from './check-command.ts';
import type { CliIo } from './cli.ts';
import { nextRenderNumber, readDraft } from './draft-record.ts';
import type { DraftRecord } from './draft-record.ts';
import type { PlanEnvironment } from './plan-command.ts';
import { readTrackingChoice } from './tracking-choice.ts';

export interface OutcomeTracking {
  env: Readonly<Record<string, string | undefined>>;
  // As in PlanEnvironment: only tests set it.
  traceExporter?: SpanExporter;
  // As in PlanEnvironment. Listened to while the tracing libraries load; main.ts listens itself
  // while the counts are sent.
  onInterrupt?: PlanEnvironment['onInterrupt'];
}

export interface OutcomeTracing {
  decision: TracingDecision;
  exporter: SpanExporter | undefined;
  onInterrupt?: PlanEnvironment['onInterrupt'];
}

const NOT_TRACED: OutcomeTracing = { decision: { kind: 'off' }, exporter: undefined };

// Called before the command writes anything.
export async function decideOutcomeTracing(tracking: OutcomeTracking | undefined): Promise<OutcomeTracing> {
  if (tracking === undefined) {
    return NOT_TRACED;
  }
  try {
    const choice = await readTrackingChoice(tracking.env);
    return { decision: readTracingSettings(tracking.env, choice), exporter: tracking.traceExporter, onInterrupt: tracking.onInterrupt };
  } catch {
    return NOT_TRACED;
  }
}

// Null when there is nothing to record or to say: tracking is off or not set up, or the plan was
// not written by a recorded run.
export async function readDraftToRecord(folder: string, { decision }: OutcomeTracing): Promise<DraftRecord | null> {
  const isSilent = decision.kind === 'off' || decision.kind === 'not-set-up';
  const draft = isSilent ? null : await readDraft(folder);
  if (draft !== null) {
    noteCodeVersion(decision);
  }
  return draft;
}

// Called before a command's own work, which may take minutes: the files may change meanwhile, but
// not the code that runs. startTracing gets the same answer later. Not waited for.
export function noteCodeVersion(decision: TracingDecision): void {
  if (isRecorded(decision)) {
    void codeVersion();
  }
}

export async function recordCheck(io: CliIo, tracing: OutcomeTracing, draft: DraftRecord | null, checked: CheckedPlan): Promise<void> {
  await recordOutcome(io, tracing, draft, 'briefrender.check', async () => checkFacts(checked));
}

export function checkFacts({ plan, report, summary }: CheckedPlan): OutcomeFacts<'briefrender.check'> {
  const unmatchedCount = report.unsupported_claims.length;
  const sentenceCount = plan.scenes.reduce((total, scene) => total + splitSentences(scene.narration.text).length, 0);
  return {
    plan_revision: plan.revision,
    checker_failures: summary.failures.length,
    scenes: summary.scenes,
    scenes_compared: summary.scenes_compared,
    scenes_not_compared: summary.scenes_not_compared.length,
    sentences_audited: summary.sentences_audited,
    // Those of scenes that cite evidence, and those too short to be a claim.
    sentences_not_audited: sentenceCount - summary.sentences_audited,
    checker_matched_claims: summary.sentences_audited - unmatchedCount,
    checker_unmatched_claims: unmatchedCount,
    questions_asked: summary.questions_asked,
    questions_answered: summary.questions_answered,
    questions_not_answered: summary.questions_asked - summary.questions_answered,
    questions_unanswerable: summary.questions_unanswerable,
    elements_differing: summary.elements_differing.length,
    elements_not_compared: summary.elements_not_compared.length,
  };
}

// `plan` is the plan that was rendered, and `draft` was read before it.
export async function recordResult(io: CliIo, tracing: OutcomeTracing, draft: DraftRecord | null, plan: VideoPlan, folder: string): Promise<void> {
  if (draft === null) {
    return;
  }
  // A render takes a while. If a plan run wrote another draft since, nobody can tell which of
  // the two this plan came from.
  const draftNow = await readDraft(folder);
  if (draftNow?.planTrace.traceId !== draft.planTrace.traceId) {
    return;
  }
  await recordOutcome(io, tracing, draft, 'briefrender.result', async () => {
    const renderNumber = await nextRenderNumber(folder, draft.planTrace.traceId);
    return resultFacts(draft, plan, renderNumber, new Date());
  });
}

export function resultFacts(draft: DraftRecord, plan: VideoPlan, renderNumber: number, renderedAt: Date): OutcomeFacts<'briefrender.result'> {
  const timesEdited = plan.revision - draft.revision;
  const secondsSinceDraft = Math.round((renderedAt.getTime() - draft.draftedAt.getTime()) / 1000);
  const { share_kept: shareKept, ...changes } = compareWithDraft(draft.scenes, plan);
  const isEdited = timesEdited > 0 || changes.scenes_touched > 0;
  return {
    render_number: renderNumber,
    plan_revision: plan.revision,
    // Both are left out when they cannot be true: a plan.json put back by hand, a changed clock.
    ...(timesEdited >= 0 ? { times_edited: timesEdited } : {}),
    ...(secondsSinceDraft >= 0 ? { seconds_since_draft: secondsSinceDraft } : {}),
    edited: isEdited,
    ...changes,
    // A draft without an edit was perhaps never read. A share of 1 would look like approval, so it
    // is missing data instead.
    ...(isEdited && shareKept !== undefined ? { share_kept: shareKept } : {}),
  };
}

function writeRefusal(io: CliIo, command: string, refusal: TracingRefusal): void {
  io.stderr.write(`${printableSentence(`This ${command} is not recorded. ${refusal.message}`)}\n`);
}

function writeInterrupted(io: CliIo, command: string): void {
  io.stderr.write(`This ${command} is not recorded: it was interrupted after its own work was done.\n`);
}

async function recordOutcome<Name extends OutcomeName>(
  io: CliIo,
  tracing: OutcomeTracing,
  draft: DraftRecord | null,
  name: Name,
  countFacts: () => Promise<OutcomeFacts<Name>>,
): Promise<void> {
  if (draft === null) {
    return;
  }
  const { planTrace } = draft;
  const command = COMMAND_OF_OUTCOME[name];
  await recordAfterWork(io, tracing, {
    command,
    adding: `Adding counts of this ${command}, and no text,`,
    target: 'the trace of its plan run',
    readRunFacts: async () => planTrace,
    prepare: async () => {
      const facts = await countFacts();
      return (run) => run.recordOutcome(planTrace, name, facts);
    },
  });
}

export interface LateRecord {
  // As in "This check is not recorded."
  command: string;
  // The start of the line that says what is recorded, and which trace it goes to.
  adding: string;
  target: string;
  readRunFacts: () => Promise<RunFacts>;
  // Gets everything ready before the tracing libraries are loaded, and gives what then records it.
  prepare: () => Promise<(run: RunTracing) => void>;
}

// Records something about a command whose own work is done. A signal therefore ends only this extra
// work, and the command keeps its exit code. Never throws.
export async function recordAfterWork(io: CliIo, { decision, exporter, onInterrupt }: OutcomeTracing, record: LateRecord): Promise<void> {
  const { command, adding, target } = record;
  if (decision.kind === 'refused') {
    writeRefusal(io, command, decision.refusal);
    return;
  }
  if (!isRecorded(decision)) {
    return;
  }
  let stopListening: (() => void) | undefined;
  const interrupted = new Promise<'interrupted'>((resolve) => {
    stopListening = onInterrupt?.(() => resolve('interrupted'));
  });
  try {
    // Before the facts are counted, because that uses up a render's number.
    const storeRefusal = await Promise.race([findStoreRefusal(decision), interrupted]);
    if (storeRefusal === 'interrupted') {
      writeInterrupted(io, command);
      return;
    }
    if (storeRefusal !== null) {
      writeRefusal(io, command, storeRefusal);
      return;
    }
    const addTo = await record.prepare();
    const run = await Promise.race([startTracing(decision, exporter, record.readRunFacts), interrupted]);
    if (run === 'interrupted') {
      writeInterrupted(io, command);
      return;
    }
    if (run !== null) {
      addTo(run);
    }
    const place = decision.kind === 'on' ? `to ${target} at ${decision.settings.baseUrl}` : `for ${target}, to ${decision.store.address}`;
    io.stdout.write(`${printableSentence(`${adding} ${place}. ${OPT_OUT_HINT}`)}\n`);
  } catch {
    io.stderr.write(`This ${command} is not recorded: tracing could not be started.\n`);
  } finally {
    stopListening?.();
  }
}
