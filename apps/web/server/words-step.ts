// The spoken words of a video, written by a model. The only file of the web app that calls the paid
// `plan` command (apps/cli/src/plan-command.ts), which compares the approved price, keeps the run
// below it and writes down what it cost. A first cut has the free stand-in's words, which repeat the
// slides; this step puts words for the viewer in their place.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readDeckViewer } from '../../../packages/contracts/src/drawn-deck.ts';
import { planNotes } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { readDeckFile, readPlanFile, readPlanFingerprints } from '../../cli/src/edit-files.ts';
import { interruptedExitCode, runPlanCommand } from '../../cli/src/plan-command.ts';
import type { PlanEnvironment } from '../../cli/src/plan-command.ts';
import { fileSystemError, planCostHistoryPath, planJsonPath } from '../../cli/src/plan-files.ts';
import { whyNotReplacePlan } from '../../cli/src/written-plan.ts';
import { writeFileAtomically } from '../../media-executor/src/job-files.ts';
import { tracingVariablesSet } from '../../orchestrator/director/director-graph.ts';
import { FREE_STAND_IN_NOTE } from '../../orchestrator/director/free-stand-in.ts';
import { PlanError } from '../../orchestrator/director/plan-errors.ts';
import { defaultPlanSettings } from '../../orchestrator/director/plan-settings.ts';
import { previewPlanRun } from '../../orchestrator/director/preview.ts';
import { flushTracing } from '../../orchestrator/gateway/langfuse-setup.ts';
import { GatewayError } from '../../orchestrator/gateway/model-gateway.ts';
import { sentenceWithoutFolder } from './problem-sentence.ts';
import { centsRoundedUp, noPaidReason, refusalReply, trackingLine } from './story-step.ts';
import type { StoryTools } from './story-step.ts';
import type { RunCost, StoryRefusalReply, StoryRunView, WordsBody, WordsPrice, WordsView } from './story-types.ts';

const PREVIOUS_PLAN = 'plan.previous.json';

// ── Reading ──────────────────────────────────────────────────────────────────

const areCopied = (plan: VideoPlan) => planNotes(plan).includes(FREE_STAND_IN_NOTE);

// Null while there is no video, or none that can be read: the editor says why.
export async function readWords(folder: string): Promise<WordsView | null> {
  const [plan, deck] = [await readPlanFile(folder), await readDeckFile(folder)];
  if (!plan.ok || !deck.ok) {
    return null;
  }
  // Also in a text editor. A video from before `plan` kept a fingerprint shows only the editor's changes.
  const isOtherThanWritten = (await readPlanFingerprints(folder)).length > 0 && (await whyNotReplacePlan(folder)) !== null;
  return { areCopied: areCopied(plan.value), areChanged: plan.value.revision > 0 || isOtherThanWritten, viewer: readDeckViewer(deck.value).viewer };
}

// ── The price ────────────────────────────────────────────────────────────────

// Computed as `plan --preview` does; nothing is sent.
async function previewWords(folder: string) {
  const deck = await readDeckFile(folder);
  if (!deck.ok) {
    return refusalReply('refused', 'The slides of this video cannot be read. Open the video to see why.');
  }
  try {
    return await previewPlanRun(deck.value, defaultPlanSettings(deck.value));
  } catch (error) {
    if (error instanceof PlanError || error instanceof GatewayError) {
      return refusalReply('refused', sentenceWithoutFolder(error.message, folder));
    }
    throw error;
  }
}

export async function priceWords(folder: string, tools: StoryTools): Promise<Omit<WordsPrice, 'turn'> | StoryRefusalReply> {
  const preview = await previewWords(folder);
  if ('ok' in preview) {
    return preview;
  }
  return {
    atMost: centsRoundedUp(preview.maxCostUsd),
    expected: centsRoundedUp(preview.expectedCostUsd),
    digest: preview.digest,
    tracking: await trackingLine(tools),
  };
}

// The model's answers are kept in the project, so for the same slides it gives the same words again.
function replacedLine({ areCopied, areChanged }: WordsView): string {
  if (areCopied && !areChanged) {
    return 'Nothing shows whether you have changed the words of this video. New ones take their place.';
  }
  if (!areChanged) {
    return 'A model has written the words of this video already. For the same slides you get the same words again.';
  }
  return areCopied ? 'You have changed the words of this video. New ones take their place.' : 'You have changed the words that a model wrote. For the same slides you get its first words back, in place of yours.';
}

// Why this run must not start, or null. The command checks the price and the key again; asked here,
// the page hears of it at once, and nothing counts as a run that has begun.
export async function findWordsProblem(folder: string, body: WordsBody, tools: StoryTools): Promise<StoryRefusalReply | null> {
  const words = await readWords(folder);
  if (words === null) {
    return refusalReply('refused', 'There is no video yet whose words could be written.');
  }
  // The command refuses for the last reason too; asked here, the person can answer.
  const mayLoseWords = words.areChanged || !words.areCopied || (await whyNotReplacePlan(folder)) !== null;
  if (mayLoseWords && !body.replace) {
    return refusalReply('would_replace_words', replacedLine(words));
  }
  const [langSmith] = tracingVariablesSet(tools.env);
  const reason = langSmith === undefined ? await noPaidReason(tools) : `LangSmith tracing is turned on (${langSmith}), which would send the text of your slides there. Turn it off and start the app again.`;
  if (reason !== null) {
    return refusalReply('refused', reason);
  }
  const preview = await previewWords(folder);
  if ('ok' in preview) {
    return preview;
  }
  return body.digest === preview.digest ? null : refusalReply('approval_does_not_fit', 'The price has changed since it was shown. Nothing was sent.');
}

// ── The run ──────────────────────────────────────────────────────────────────

async function readTextFile(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (fileSystemError(error)?.code !== 'ENOENT') throw error;
    return '';
  }
}

// Each paid run adds one line to the history. A run that added none was refused before it sent
// anything, unless it says what it cost and only the line could not be written.
async function costOf(folder: string, historyBefore: string, printed: string): Promise<RunCost | 'unknown' | null> {
  const added = (await readTextFile(planCostHistoryPath(folder))).slice(historyBefore.length).trim();
  if (added === '') {
    return /^Total: /m.test(printed) ? 'unknown' : null;
  }
  const { total_cost_usd: known, counted_against_approval: counted } = JSON.parse(added) as { total_cost_usd: number; counted_against_approval: { requests_sent: number; cost_usd: number } };
  return counted.requests_sent === 0 && known === 0 && counted.cost_usd === 0 ? null : { known: centsRoundedUp(known), atMost: centsRoundedUp(Math.max(known, counted.cost_usd)) };
}

function onAbort(signal: AbortSignal): NonNullable<PlanEnvironment['onInterrupt']> {
  return (listener) => {
    const stop = () => listener('SIGINT');
    if (signal.aborted) {
      stop();
    }
    signal.addEventListener('abort', stop, { once: true });
    return () => signal.removeEventListener('abort', stop);
  };
}

// The words that were there are kept once beside the new ones, before these take their place. Whether
// they did is read from the files: the command also fails when only its cost record was not written.
export async function writeWords(folder: string, { digest, replace }: WordsBody, tools: StoryTools, signal: AbortSignal): Promise<StoryRunView & { state: 'ended' }> {
  const historyBefore = await readTextFile(planCostHistoryPath(folder));
  let planBefore: string | null = null;
  const beforeReplacingPlan = async () => {
    const text = await readTextFile(planJsonPath(folder));
    await writeFileAtomically(join(folder, PREVIOUS_PLAN), text);
    planBefore = text;
  };
  let printed = '';
  let problems = '';
  const io = { stdout: { write: (text: string) => (printed += text) }, stderr: { write: (text: string) => (problems += text) } };
  const exitCode = await runPlanCommand(['plan', folder, '--confirm-cost', digest, ...(replace ? ['--replace'] : [])], io, { ...tools, onInterrupt: onAbort(signal), beforeReplacingPlan });
  const traceProblem = await flushTracing();
  const ended = { state: 'ended', what: 'words', isPaid: true, cost: await costOf(folder, historyBefore, printed) } as const;
  if (exitCode === interruptedExitCode('SIGINT')) {
    return { ...ended, result: 'stopped', messages: ['The writing was stopped. The words of the video are as they were.'] };
  }
  const lines = problems.split('\n').filter((line) => line.trim() !== '');
  const messages = lines.map((line) => sentenceWithoutFolder(line.replace(/^Plan failed: /, ''), folder));
  const wasReplaced = planBefore !== null && (await readTextFile(planJsonPath(folder))) !== planBefore;
  if (exitCode !== 0 && !wasReplaced) {
    return { ...ended, result: 'failed', messages: ['The words were not written. The ones you had are as they were.', ...messages] };
  }
  return { ...ended, result: 'written', messages: traceProblem === null ? messages : [...messages, sentenceWithoutFolder(traceProblem, folder)] };
}
