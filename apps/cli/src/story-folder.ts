// The story step on a project's folder, for the `story` command and for the web app: price it,
// propose it, change it, approve it. Every function works again from the folder alone, and says a
// refusal as a value with a code and a plain sentence.
//
//   deck.json or source.json --propose--> story.json --change--> story.json --approve--> brief.json
//
// story.json is replaced only by a finished result: a run that fails or is stopped leaves the
// earlier one as it was. What a paid run spent is written down however it ends.
import { join } from 'node:path';
import type { SpanExporter } from '@opentelemetry/sdk-trace-node';
import { MAX_BRIEF_BYTES } from '../../../packages/contracts/src/brief.ts';
import { printableJson, printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { SOURCE_MATERIAL_FILE } from '../../../packages/contracts/src/source-material.ts';
import type { SourceMaterial } from '../../../packages/contracts/src/source-material.ts';
import { STORY_FILE, StoryChangesSchema, StoryRequestSchema, parseStory } from '../../../packages/contracts/src/story.ts';
import type { Story } from '../../../packages/contracts/src/story.ts';
import { DEFAULT_BRAND } from '../../media-executor/src/brief-deck/brand.ts';
import { makeDeck } from '../../media-executor/src/brief-deck/make-deck.ts';
import { readFileSafely } from '../../media-executor/src/brief-deck/safe-file.ts';
import { findOutsideLink, outsideLinkRefusal, writeFileAtomically } from '../../media-executor/src/job-files.ts';
import { createAnthropicGateway } from '../../orchestrator/gateway/anthropic-gateway.ts';
import { withBudgetGuard } from '../../orchestrator/gateway/budget-guard.ts';
import type { BudgetGuardedGateway } from '../../orchestrator/gateway/budget-guard.ts';
import { GatewayError, sha256Hex } from '../../orchestrator/gateway/model-gateway.ts';
import type { ModelGateway } from '../../orchestrator/gateway/model-gateway.ts';
import { withReplyCache } from '../../orchestrator/gateway/reply-cache.ts';
import { createUsageLedger, withUsageLedger } from '../../orchestrator/gateway/usage-ledger.ts';
import { changeStory as withChanges, storyWarnings } from '../../orchestrator/story/change-story.ts';
import { findQuote } from '../../orchestrator/story/find-quote.ts';
import { materialSha256, previewStory as priceStory } from '../../orchestrator/story/preview-story.ts';
import { proposeStory as proposeFrom } from '../../orchestrator/story/propose-story.ts';
import type { ProposedStory } from '../../orchestrator/story/propose-story.ts';
import { StoryError } from '../../orchestrator/story/story-error.ts';
import { storyFacts } from '../../orchestrator/story/story-facts.ts';
import type { StoryEnding, StoryFailureCode } from '../../orchestrator/story/story-facts.ts';
import { defaultStorySettings } from '../../orchestrator/story/story-limits.ts';
import { slideTextProblem } from '../../orchestrator/story/check-proposal.ts';
import { createStoryStandInGateway } from '../../orchestrator/story/story-stand-in.ts';
import { storyToBrief } from '../../orchestrator/story/story-to-brief.ts';
import { paidRunRefusal } from './plan-command.ts';
import { REPLY_CACHE_FOLDER, appendJsonLine, costFileJson, fileSystemError, findPaidOutputLink, findUnwritablePlace, totalCostUsd } from './plan-files.ts';
import type { ApprovedRun } from './plan-files.ts';
import { withPlanLock } from './plan-lock.ts';
import { isMissing, readFolderSource, readFolderStory, refusal } from './story-files.ts';
import type {
  ApproveStoryResult,
  ChangeStoryResult,
  ProposeStoryResult,
  ReadStoryResult,
  StoryCost,
  StoryMode,
  StoryPreviewResult,
  StoryRefusal,
  StoryRequest,
  StoryState,
} from './story-results.ts';
import { planStoryTracing, startStoryRecording } from './story-tracing.ts';
import type { StoryRecording } from './story-tracing.ts';

const BRIEF_FILE = 'brief.json';
const COST_FILE = 'story-cost.json';
// One line for each paid run, so what an earlier run spent stays on record.
const COST_HISTORY_FILE = 'story-cost-history.jsonl';
const STAND_IN_OUTPUTS = [STORY_FILE, SOURCE_MATERIAL_FILE];
const PAID_OUTPUTS = [...STAND_IN_OUTPUTS, COST_FILE, COST_HISTORY_FILE, REPLY_CACHE_FOLDER];

export interface StoryEnvironment {
  // The process's own environment: the Anthropic library reads that one too.
  env: Readonly<Record<string, string | undefined>>;
  fetch: typeof fetch;
  // Stops the run: nothing more is sent, and the call returns with the code 'stopped'.
  signal?: AbortSignal;
  // Only tests set it, to keep the traces in memory.
  traceExporter?: SpanExporter;
  // How the caller waits for the trace to be sent or saved, which takes at most 10 seconds and begins
  // when the story and its cost are on disk. `sending` never rejects; it gives the sentence that says
  // what did not arrive, or null. Without this function, `sending` is waited for to its end.
  waitForTrace?: (sending: Promise<string | null>) => Promise<string | null>;
}

export interface ProposeOptions {
  // Allows a new proposal to take the place of a story that a person has changed or approved.
  replace?: boolean;
  // What the person calls the video. The free story gets it as its title when it fits on a slide.
  freeTitle?: string;
}

export interface ApproveOptions {
  // Allows the brief to take the place of a brief.json that no approval wrote.
  replace?: boolean;
}

// ── Reading and pricing ──────────────────────────────────────────────────────

export async function readStory(folder: string): Promise<ReadStoryResult> {
  const reading = await readFolderStory(folder);
  return 'story' in reading ? stateOf(reading.story) : reading;
}

export async function previewStory(folder: string, rawRequest: unknown): Promise<StoryPreviewResult | StoryRefusal> {
  const request = readRequest(rawRequest);
  if ('status' in request) {
    return request;
  }
  const source = await readFolderSource(folder);
  if ('status' in source) {
    return source;
  }
  const { material } = source;
  const price = priceStory(material, request, defaultStorySettings());
  return {
    status: 'ready',
    currency: 'USD',
    expectedCost: price.expectedCostUsd,
    maxCost: price.maxCostUsd,
    digest: price.digest,
    sourceTitle: material.title,
    passages: price.passages,
    passagesRead: price.passagesRead,
    gaps: material.gaps,
    models: price.models,
    priceSource: price.priceSource,
  };
}

function stateOf(story: Story): StoryState {
  return { status: story.approved ? 'approved' : 'proposed', story, warnings: storyWarnings(story) };
}

function readRequest(raw: unknown): StoryRequest | StoryRefusal {
  const parsed = StoryRequestSchema.safeParse(raw);
  if (parsed.success) {
    return parsed.data;
  }
  const issue = parsed.error.issues[0];
  const what = issue?.path[0] === 'outcome' ? 'What the viewer should be able to do' : issue?.path[0] === 'audience' ? 'The audience' : 'The request';
  return refusal('bad_request', `${what} cannot be used: ${printableSentence(issue?.message ?? 'it has another shape')}.`);
}

// ── Proposing ────────────────────────────────────────────────────────────────

// Each run has a trace of its own and sends it before this returns, so several can go on at once in
// one process. What did not arrive is said in the last note, or at the end of a refusal's message.
export async function proposeStory(
  folder: string,
  rawRequest: unknown,
  mode: StoryMode,
  environment: StoryEnvironment,
  options: ProposeOptions = {},
): Promise<ProposeStoryResult> {
  const request = readRequest(rawRequest);
  if ('status' in request) {
    return request;
  }
  const outsideLink = await (mode.kind === 'paid' ? findPaidOutputLink(folder, PAID_OUTPUTS) : findOutsideLink(folder, STAND_IN_OUTPUTS));
  if (outsideLink !== null) {
    return refusal('cannot_write', outsideLinkRefusal(outsideLink, 'sent or written'));
  }
  // The trace is sent when the folder is free again: that may take a while.
  let sendTrace: StoryRecording['send'] = async () => null;
  const onRecording = (recording: StoryRecording): void => {
    sendTrace = recording.send;
  };
  const waitForTrace = environment.waitForTrace ?? ((sending) => sending);
  let traceProblem: string | null = null;
  let result: ProposeStoryResult;
  try {
    result = await proposeInFolder(folder, request, mode, environment, options, onRecording);
  } finally {
    // Also after an error in this program: the trace shows what was paid for.
    traceProblem = await waitForTrace(sendTrace());
  }
  return traceProblem === null ? result : withTraceProblem(result, traceProblem);
}

function withTraceProblem(result: ProposeStoryResult, traceProblem: string): ProposeStoryResult {
  if (result.status === 'refused') {
    return { ...result, message: `${result.message} ${traceProblem}` };
  }
  return { ...result, notes: [...result.notes, traceProblem] };
}

async function proposeInFolder(
  folder: string,
  request: StoryRequest,
  mode: StoryMode,
  environment: StoryEnvironment,
  options: ProposeOptions,
  onRecording: (recording: StoryRecording) => void,
): Promise<ProposeStoryResult> {
  return underStoryLock(folder, async () => {
    const source = await readFolderSource(folder);
    if ('status' in source) {
      return source;
    }
    const earlier = await readFolderStory(folder);
    // A story.json that cannot be read may still hold a person's work.
    const holdsWork = 'story' in earlier ? earlier.story.changed_by_person || earlier.story.approved : earlier.status === 'refused';
    if (holdsWork && options.replace !== true) {
      return refusal('would_replace_changes', 'The story in this folder was changed or approved by a person, or cannot be read. A new proposal would replace it.');
    }
    return propose(folder, request, source.material, 'story' in earlier ? earlier.story : null, mode, environment, options.freeTitle, onRecording);
  });
}

async function propose(
  folder: string,
  request: StoryRequest,
  material: SourceMaterial,
  earlier: Story | null,
  mode: StoryMode,
  environment: StoryEnvironment,
  freeTitle: string | undefined,
  onRecording: (recording: StoryRecording) => void,
): Promise<ProposeStoryResult> {
  const settings = defaultStorySettings();
  const tracingPlan = await planStoryTracing(folder, mode, environment.env);
  if ('status' in tracingPlan) {
    return tracingPlan;
  }
  let approved: ApprovedRun | null = null;
  if (mode.kind === 'paid') {
    const environmentRefusal = paidRunRefusal(environment.env);
    if (environmentRefusal !== null) {
      return refusal('not_set_up', environmentRefusal);
    }
    // Priced again from what is in the folder now, so an approval covers exactly this run.
    const price = priceStory(material, request, settings);
    if (mode.digest !== price.digest) {
      return refusal('approval_does_not_fit', 'The approved price does not belong to this source, viewer and outcome as they are now. Nothing was sent. Look at the price again.');
    }
    const unwritable = await findUnwritablePlace(folder);
    if (unwritable !== null) {
      return refusal('cannot_write', `Cannot write to ${unwritable.path} (${unwritable.code}). Nothing was sent.`);
    }
    approved = { digest: price.digest, maxRequests: price.maxRequests, maxCostUsd: price.maxCostUsd };
  }

  // The same layers as a paid plan: the client, the guard that holds the price, the saved
  // replies, the record of calls, and tracing outermost.
  const ledger = createUsageLedger();
  const guard = approved === null ? null : withBudgetGuard(createAnthropicGateway({ apiKey: environment.env.ANTHROPIC_API_KEY ?? '', fetch: environment.fetch }), approved);
  const model = guard === null ? createStoryStandInGateway() : withReplyCache(guard, join(folder, REPLY_CACHE_FOLDER));
  const recorded: ModelGateway = withUsageLedger(model, ledger);
  const recording = await startStoryRecording(folder, mode, tracingPlan, environment.traceExporter);
  if ('status' in recording) {
    return recording;
  }
  onRecording(recording);
  const { tracing, notes, finish } = recording;
  const gateway = tracing === null ? recorded : tracing.traceGateway(recorded);

  let outcome: ProposalOutcome;
  let cost: StoryCost;
  let wasSent = false;
  let costProblem: string | null = null;
  let traceProblem: string | null = null;
  // What the trace says if an error in this program ends the run.
  let ending: StoryEnding = { status: 'failed', code: 'unexpected_error' };
  try {
    outcome = await outcomeOf(proposeFrom(material, request, gateway, settings), guard, environment.signal);
    ending = endingOf(outcome, material);
    // Read once: a reply still under way may arrive later.
    const records = [...ledger.records];
    const counted = guard?.readCount() ?? null;
    cost = { currency: 'USD', known: totalCostUsd(records), atMost: counted?.countedCostUsd ?? 0 };
    wasSent = (counted?.requestsSent ?? 0) > 0;
    if (approved !== null) {
      const costFile = costFileJson(gateway.name, approved, counted, records);
      costProblem =
        (await writeProblem(() => writeFileAtomically(join(folder, COST_FILE), `${JSON.stringify(costFile, null, 2)}\n`), COST_FILE)) ??
        (await writeProblem(() => appendJsonLine(join(folder, COST_HISTORY_FILE), { ...costFile, outcome: outcome.kind }), COST_HISTORY_FILE));
    }
  } finally {
    traceProblem = await finish(ending);
  }
  const costNote = costProblem === null ? null : `What this run cost could not be written down: ${costProblem}`;
  const missingFiles = [costNote, traceProblem].filter((note) => note !== null);
  // A refusal has no notes, so its message says which files are missing.
  const withMissingFiles = (message: string) => [message, ...missingFiles].join(' ');
  if (outcome.kind !== 'ok') {
    return { ...refusal(outcome.code, withMissingFiles(outcome.message)), cost: wasSent ? cost : null };
  }

  const proposal = storyOf(outcome.proposed, material, request, earlier, approved === null ? null : settings.propose.model);
  const isTitled = approved === null && freeTitle !== undefined && slideTextProblem('title', freeTitle) === null;
  const story = isTitled ? { ...proposal, title: freeTitle, title_own_words: true } : proposal;
  const problem =
    // Kept beside the story, because `brief` will replace the deck.json it may come from.
    (await writeProblem(() => writeFileAtomically(join(folder, SOURCE_MATERIAL_FILE), `${printableJson(material, 2)}\n`), SOURCE_MATERIAL_FILE)) ??
    (await writeStory(folder, story));
  if (problem !== null) {
    return { ...refusal('cannot_write', withMissingFiles(problem)), cost: approved === null ? null : cost };
  }
  return { ...stateOf(story), cost, notes: [...notes, ...missingFiles] };
}

type ProposalOutcome =
  | { kind: 'ok'; proposed: ProposedStory }
  | { kind: 'failed'; code: 'nothing_supported' | 'model_failed'; traceCode: StoryFailureCode; message: string }
  | { kind: 'stopped'; code: 'stopped'; message: string };

function endingOf(outcome: ProposalOutcome, material: SourceMaterial): StoryEnding {
  switch (outcome.kind) {
    case 'ok':
      return { status: 'proposed', facts: storyFacts(outcome.proposed, material.passages.length) };
    case 'failed':
      return { status: 'failed', code: outcome.traceCode };
    case 'stopped':
      return { status: 'failed', code: 'stopped' };
  }
}

// Waits for the proposal or for the signal, whichever comes first. The guard is stopped before
// anything else can run, so no request starts after the signal.
async function outcomeOf(proposing: Promise<ProposedStory>, guard: BudgetGuardedGateway | null, signal: AbortSignal | undefined): Promise<ProposalOutcome> {
  const settled = proposing.then(
    (proposed): ProposalOutcome => ({ kind: 'ok', proposed }),
    (error: unknown): ProposalOutcome => {
      if (error instanceof StoryError) {
        return { kind: 'failed', code: 'nothing_supported', traceCode: error.code, message: error.message };
      }
      if (error instanceof GatewayError) {
        return { kind: 'failed', code: 'model_failed', traceCode: error.code, message: `No story was made. ${printableSentence(error.message)}` };
      }
      throw error;
    },
  );
  if (signal === undefined) {
    return settled;
  }
  let stopListening = () => {};
  const stopped = new Promise<ProposalOutcome>((resolve) => {
    const stop = () => {
      guard?.stop('The run was stopped, so nothing more was sent.');
      resolve({ kind: 'stopped', code: 'stopped', message: 'The proposal was stopped. The earlier story, if there was one, is unchanged.' });
    };
    if (signal.aborted) {
      stop();
    } else {
      signal.addEventListener('abort', stop, { once: true });
      stopListening = () => signal.removeEventListener('abort', stop);
    }
  });
  // Nobody waits for the proposal after a stop; its failure must not end the process.
  settled.catch(() => {});
  try {
    return await Promise.race([stopped, settled]);
  } finally {
    stopListening();
  }
}

function storyOf(proposed: ProposedStory, material: SourceMaterial, request: StoryRequest, earlier: Story | null, model: string | null): Story {
  return {
    schema_version: 1,
    revision: (earlier?.revision ?? 0) + 1,
    source: {
      id: material.id,
      title: material.title,
      material_sha256: materialSha256(material),
      passages: material.passages.length,
      passages_read: proposed.passagesRead,
    },
    request,
    written_by: model === null ? { kind: 'stand_in' } : { kind: 'model', model },
    title: proposed.title,
    title_own_words: false,
    points: proposed.points,
    left_out: proposed.left_out,
    dropped: proposed.dropped,
    changed_by_person: false,
    approved: false,
    ...(earlier?.brief_sha256 === undefined ? {} : { brief_sha256: earlier.brief_sha256 }),
  };
}

// ── Changing and approving ───────────────────────────────────────────────────

// `rawChanges`: a list of StoryChange. All of them are made, or none.
export async function changeStory(folder: string, revision: number, rawChanges: unknown): Promise<ChangeStoryResult> {
  const parsed = StoryChangesSchema.safeParse(rawChanges);
  if (!parsed.success) {
    return refusal('bad_request', `The changes cannot be used: ${printableSentence(parsed.error.issues[0]?.message ?? 'they have another shape')}.`);
  }
  return withCurrentStory(folder, revision, async (story) => {
    const changed = withChanges(story, parsed.data);
    const problem = await writeStory(folder, changed);
    return problem === null ? stateOf(changed) : refusal('cannot_write', problem);
  });
}

// Writes brief.json, which `brief` turns into slides.
export async function approveStory(folder: string, revision: number, options: ApproveOptions = {}): Promise<ApproveStoryResult> {
  return withCurrentStory(folder, revision, async (story): Promise<ApproveStoryResult> => {
    const source = await readFolderSource(folder);
    // Without a source left, the quotes in the story are all there is, and they are enough.
    if ('status' in source && source.code !== 'no_source') {
      return source;
    }
    if ('material' in source && !isStillAbout(story, source.material)) {
      return refusal('source_changed', 'The source in this folder is another one now, or its words have changed since this story was made. Propose a new story, or put the earlier source back.');
    }
    const brief = storyToBrief(story);
    const briefText = `${printableJson(brief, 2)}\n`;
    const briefBytes = Buffer.from(briefText);
    // Found out now and not one command later, when the story looks finished.
    const made = makeDeck({ brief, briefBytes, briefFileName: BRIEF_FILE, brand: DEFAULT_BRAND });
    if (made.status === 'refused') {
      return refusal('cannot_change', `The story does not fit on slides: ${made.issues[0]?.message ?? 'a text is too long.'}`);
    }
    const briefPath = join(folder, BRIEF_FILE);
    if (options.replace !== true && !(await mayReplaceBrief(briefPath, briefBytes, story.brief_sha256))) {
      return refusal('would_replace_brief', `${BRIEF_FILE} is already in this folder and was not made by approving this story, or was changed since. Approving would replace it.`);
    }
    const approvedStory: Story = { ...story, approved: true, brief_sha256: sha256Hex(briefText) };
    // The story last: if it cannot be written it is still "proposed", and approving again works.
    const problem = (await writeProblem(() => writeFileAtomically(briefPath, briefText), BRIEF_FILE)) ?? (await writeStory(folder, approvedStory));
    return problem === null ? { ...stateOf(approvedStory), briefPath } : refusal('cannot_write', problem);
  });
}

// The same file may be read again, by a better reader; then its quotes still have to be there.
function isStillAbout(story: Story, material: SourceMaterial): boolean {
  if (story.source.id !== material.id) {
    return false;
  }
  const quotes = story.points.flatMap((point) => point.statements.flatMap((statement) => statement.quotes));
  const isStillThere = (quote: string) => material.passages.some((passage) => findQuote(quote, passage.text) !== null);
  return story.source.material_sha256 === materialSha256(material) || quotes.every((quote) => isStillThere(quote.text));
}

async function mayReplaceBrief(path: string, newBytes: Uint8Array, lastApprovedSha256: string | undefined): Promise<boolean> {
  const existing = await readFileSafely(path, { maxBytes: MAX_BRIEF_BYTES });
  if (existing.status === 'failed') {
    return isMissing(existing);
  }
  return Buffer.from(newBytes).equals(existing.bytes) || sha256Hex(Buffer.from(existing.bytes).toString('utf8')) === lastApprovedSha256;
}

// Runs `work` on the story that the caller last saw, and on no other.
async function withCurrentStory<Result>(folder: string, revision: number, work: (story: Story) => Promise<Result>): Promise<Result | StoryRefusal> {
  const outsideLink = await findOutsideLink(folder, [STORY_FILE, BRIEF_FILE]);
  if (outsideLink !== null) {
    return refusal('cannot_write', outsideLinkRefusal(outsideLink, 'written'));
  }
  return underStoryLock(folder, async () => {
    const reading = await readFolderStory(folder);
    if (!('story' in reading)) {
      return reading.status === 'refused' ? reading : refusal('no_story', 'There is no story in this folder yet.');
    }
    if (reading.story.revision !== revision) {
      return refusal('stale_revision', 'The story was changed in the meantime, so nothing was done. Look at it again first.');
    }
    try {
      return await work(reading.story);
    } catch (error) {
      if (error instanceof StoryError) {
        return refusal('cannot_change', printableSentence(error.message));
      }
      throw error;
    }
  });
}

// ── Files ────────────────────────────────────────────────────────────────────

async function underStoryLock<Result>(folder: string, work: () => Promise<Result>): Promise<Result | StoryRefusal> {
  const locked = await withPlanLock(folder, work, STORY_FILE);
  if (locked.ok) {
    return locked.value;
  }
  return refusal(locked.issue.code === 'plan_locked' ? 'busy' : 'cannot_write', locked.issue.message);
}

async function writeStory(folder: string, story: Story): Promise<string | null> {
  // What is written is read again tomorrow, so it has to pass the same check today.
  const check = parseStory(story);
  if (check.status === 'refused') {
    return check.reason;
  }
  return writeProblem(() => writeFileAtomically(join(folder, STORY_FILE), `${printableJson(story, 2)}\n`), STORY_FILE);
}

// Null when the file was written, else the sentence that says why not.
async function writeProblem(write: () => Promise<void>, fileName: string): Promise<string | null> {
  try {
    await write();
    return null;
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    return `Cannot write ${fileName} (${fileError.code}).`;
  }
}
