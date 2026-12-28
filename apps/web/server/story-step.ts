// The only file of the web app that calls the story step (apps/cli/src/story-folder.ts). It puts
// what the step says into the words of the page, and decides what a run gets from the environment.
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import type { SourceMaterial } from '../../../packages/contracts/src/source-material.ts';
import { placeOfSource } from '../../../packages/contracts/src/story.ts';
import { readDeckFile } from '../../cli/src/edit-files.ts';
import { paidRunRefusal } from '../../cli/src/plan-command.ts';
import { readFolderSource } from '../../cli/src/story-files.ts';
import { approveStory, changeStory, previewStory, proposeStory, readStory } from '../../cli/src/story-folder.ts';
import type { StoryEnvironment } from '../../cli/src/story-folder.ts';
import type { Quote, StoryCost, StoryPoint, StoryRefusal, StoryState } from '../../cli/src/story-results.ts';
import { readTrackingChoice } from '../../cli/src/tracking-choice.ts';
import { resolveJobFile } from '../../media-executor/src/job-files.ts';
import { VOICE_FILE } from '../../media-executor/src/voice/voice-file.ts';
import { isRecorded, NOT_RECORDED_LINE, readTracingSettings } from '../../orchestrator/gateway/langfuse-setup.ts';
import { sentenceWithoutFolder } from './problem-sentence.ts';
import type { ProjectState } from './project-store.ts';
import type { PointView, ProposeBody, QuoteView, RunCost, StoryFiles, StoryPrice, StoryQuestion, StoryRefusalReply, StoryRunView, StoryView } from './story-types.ts';

export type StoryTools = Pick<StoryEnvironment, 'env' | 'fetch'>;

const NO_KEY = 'No Anthropic key is set, so a model cannot write anything here. The key is set where the app is started, as the environment variable ANTHROPIC_API_KEY.';
// Codes of the story step that the page answers with more than the sentence.
const CODES_FOR_PAGE = ['busy', 'stale_revision', 'would_replace_changes', 'would_replace_brief', 'approval_does_not_fit'] as const;

export function refusalReply(reason: StoryRefusalReply['reason'], message: string): StoryRefusalReply {
  return { ok: false, reason, messages: [message] };
}

function replyFor(refusal: StoryRefusal, folder: string): StoryRefusalReply {
  const reason = CODES_FOR_PAGE.find((code) => code === refusal.code) ?? 'refused';
  return refusalReply(reason, sentenceWithoutFolder(refusal.message, folder));
}

// ── Reading ──────────────────────────────────────────────────────────────────

function quoteView({ text, source, url }: Quote): QuoteView {
  return { text, place: printableSentence(placeOfSource(source)), url: url ?? null };
}

function pointView({ id, heading, heading_own_words, statements }: StoryPoint): PointView {
  return {
    id,
    heading,
    isOwnWords: heading_own_words,
    statements: statements.map((statement) => ({ id: statement.id, text: statement.text, isOwnWords: statement.own_words, quotes: statement.quotes.map(quoteView) })),
  };
}

function storyView({ status, story, warnings }: StoryState): StoryView {
  return {
    revision: story.revision,
    isApproved: status === 'approved',
    isCopied: story.written_by.kind === 'stand_in',
    question: story.request,
    title: story.title,
    isOwnTitle: story.title_own_words,
    points: story.points.map(pointView),
    leftOut: story.left_out,
    takenOut: story.dropped.map(({ text, explanation }) => ({ text, explanation })),
    warnings,
    passages: story.source.passages,
    passagesRead: story.source.passages_read,
  };
}

export async function hasStory(folder: string): Promise<boolean> {
  return (await readStory(folder)).status !== 'not_proposed';
}

// The file name of a web page is only the end of its address.
function nameOf({ kind, title, origin }: SourceMaterial): string {
  const isWebPage = kind === 'web_page' && origin.url !== undefined;
  return isWebPage ? title : (origin.filename ?? title);
}

export async function readStoryFiles(folder: string, state: ProjectState): Promise<Omit<StoryFiles, 'words'>> {
  const [reading, source, deckRead] = [await readStory(folder), await readFolderSource(folder), await readDeckFile(folder)];
  const hasStory = reading.status === 'proposed' || reading.status === 'approved';
  const deck = deckRead.ok ? deckRead.value : null;
  // Approving a story writes a brief, and the deck names the brief it was made from.
  const approvedBrief = reading.status === 'approved' ? reading.story.brief_sha256 : undefined;
  const isDeckOfStory = approvedBrief !== undefined && deck?.source.sha256 === approvedBrief;
  const video = isDeckOfStory ? 'of this story' : 'other';
  const nameInDeck = printableSentence(String(deck?.source.filename ?? 'your source'));
  return {
    sourceName: 'material' in source ? printableSentence(nameOf(source.material)) : nameInDeck,
    sourceProblem: 'material' in source ? null : sentenceWithoutFolder(source.message, folder),
    story: hasStory ? storyView(reading) : null,
    storyProblem: reading.status === 'refused' ? sentenceWithoutFolder(reading.message, folder) : null,
    video: state === 'draft' ? 'none' : video,
    canKeepSlides: state === 'draft' && deck !== null && !isDeckOfStory && deck.source.format !== 'ipynb',
    slideWord: deck?.source.format === 'pdf' ? 'pages' : 'slides',
    hasVoice: typeof (await resolveJobFile(folder, VOICE_FILE)) !== 'string',
    // Slides made from a brief have a brand and are drawn by the player itself.
    slidesHavePictures: deck !== null && (deck.brand !== undefined || deck.units.every((unit) => unit.background !== null)),
  };
}

// ── Money ────────────────────────────────────────────────────────────────────

// Rounded up to a whole cent, so that no number on the page is less than what can be paid.
export function centsRoundedUp(amount: number): string {
  let cents = Math.ceil(Number((amount * 100).toFixed(6)));
  if (cents / 100 < amount) {
    cents += 1;
  }
  return `$${(cents / 100).toFixed(2)}`;
}

function costView({ known, atMost }: StoryCost): RunCost {
  return { known: centsRoundedUp(known), atMost: centsRoundedUp(atMost) };
}

async function readTracking({ env }: StoryTools) {
  return readTracingSettings(env, await readTrackingChoice(env));
}

export async function noPaidReason(tools: StoryTools): Promise<string | null> {
  if ((tools.env.ANTHROPIC_API_KEY ?? '') === '') {
    return NO_KEY;
  }
  const tracking = await readTracking(tools);
  return paidRunRefusal(tools.env) ?? (tracking.kind === 'refused' ? tracking.refusal.message : null);
}

// The person's own server or trace storage may record a paid run. That is told with the price, before they approve.
export async function trackingLine(tools: StoryTools): Promise<string | null> {
  const decision = await readTracking(tools);
  if (!isRecorded(decision)) {
    return null;
  }
  const includesText = decision.kind === 'on' ? decision.settings.includeContent : decision.includeContent;
  const what = includesText ? 'the same text and the answers' : 'the cost and the times of the run, but not the text';
  if (decision.kind === 'on') {
    return `Tracking is turned on: your Langfuse server at ${decision.settings.baseUrl} also gets ${what}.`;
  }
  const savedWhat = includesText ? what : `${what},`;
  return printableSentence(`Tracking is turned on: ${savedWhat} are also saved at ${decision.store.address}.`);
}

export async function priceStory(folder: string, question: StoryQuestion, tools: StoryTools): Promise<Omit<StoryPrice, 'turn'> | StoryRefusalReply> {
  const preview = await previewStory(folder, question);
  if (preview.status === 'refused') {
    return replyFor(preview, folder);
  }
  const { maxCost, expectedCost, digest, passages, passagesRead, gaps } = preview;
  return {
    atMost: centsRoundedUp(maxCost),
    expected: centsRoundedUp(expectedCost),
    digest,
    passages,
    passagesRead,
    gaps: gaps.map(({ place, reason }) => ({ place, reason })),
    tracking: await trackingLine(tools),
  };
}

// ── Proposing, changing, approving ───────────────────────────────────────────

const questionOf = ({ audience, outcome }: StoryQuestion): StoryQuestion => ({ audience, outcome });

// Why this proposal must not start, or null. The story step checks the same again; asked here, the
// page hears of it at once, and nothing counts as a run that has begun.
export async function findProposalProblem(folder: string, body: ProposeBody, tools: StoryTools): Promise<StoryRefusalReply | null> {
  const reading = await readStory(folder);
  const holdsWork = ['refused', 'approved'].includes(reading.status) || ('story' in reading && reading.story.changed_by_person);
  if (holdsWork && !body.replace) {
    return refusalReply('would_replace_changes', 'You have changed or approved this story, or it cannot be read. A new one takes its place, and this one is lost.');
  }
  const preview = await previewStory(folder, questionOf(body));
  if (preview.status === 'refused') {
    return replyFor(preview, folder);
  }
  if (body.digest === null) {
    return null;
  }
  const reason = await noPaidReason(tools);
  if (reason !== null) {
    return refusalReply('refused', reason);
  }
  return body.digest === preview.digest ? null : refusalReply('approval_does_not_fit', 'The price has changed since it was shown. Nothing was sent.');
}

// `title` is what the person called the project.
export async function runProposal(folder: string, title: string, body: ProposeBody, tools: StoryTools, signal: AbortSignal): Promise<StoryRunView & { state: 'ended' }> {
  const isPaid = body.digest !== null;
  const mode = body.digest === null ? ({ kind: 'stand_in' } as const) : ({ kind: 'paid', digest: body.digest } as const);
  // Without any setting nothing is traced, so the free run sends nothing at all.
  const environment = isPaid ? { ...tools, signal } : { env: {}, fetch: refuseNetwork, signal };
  const result = await proposeStory(folder, questionOf(body), mode, environment, { replace: body.replace, freeTitle: title });
  const cost = result.cost === null || !isPaid ? null : costView(result.cost);
  if (result.status === 'refused') {
    const ending = result.code === 'stopped' ? 'stopped' : 'failed';
    return { state: 'ended', what: 'story', isPaid, result: ending, messages: [sentenceWithoutFolder(result.message, folder)], cost };
  }
  const notes = isPaid ? result.notes : [];
  // The page said beside the price whether the run is tracked, and where.
  const messages = notes.filter((note) => !saysWhetherTracked(note)).map((note) => sentenceWithoutFolder(note, folder));
  return { state: 'ended', what: 'story', isPaid, result: 'written', messages, cost };
}

// How the line begins that says where a trace goes (startLine in langfuse-run.ts).
const START_OF_TRACKING_LINES = ['Tracing this run to ', 'Saving the trace of this run to '];

function saysWhetherTracked(note: string): boolean {
  return note === NOT_RECORDED_LINE || START_OF_TRACKING_LINES.some((start) => note.startsWith(start));
}

const refuseNetwork = (async () => {
  throw new Error('The free story is made without the network.');
}) as unknown as typeof fetch;

export async function changeStoryIn(folder: string, revision: number, changes: unknown): Promise<StoryRefusalReply | null> {
  const changed = await changeStory(folder, revision, changes);
  return changed.status === 'refused' ? replyFor(changed, folder) : null;
}

export async function approveStoryIn(folder: string, revision: number, replace: boolean): Promise<StoryRefusalReply | null> {
  const approved = await approveStory(folder, revision, { replace });
  return approved.status === 'refused' ? replyFor(approved, folder) : null;
}
