// One update of a job folder to a new brief: works out the new deck.json and plan.json in
// memory, and writes them only when the caller names the digest of exactly this update.
import { createHash } from 'node:crypto';
import type { Deck, DeckBrand } from '../../../packages/contracts/src/deck.ts';
import { FactListSchema } from '../../../packages/contracts/src/drawn-deck.ts';
import type { RenderManifest } from '../../../packages/contracts/src/render-manifest.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { compileManifest } from '../../../packages/render/src/compile-manifest.ts';
import type { PictureSize } from '../../../packages/render/src/compile-manifest.ts';
import { loadCaptionFontMetrics } from '../../../packages/render/src/font-metrics.ts';
import { unchangedSceneIds } from '../../../packages/render/src/unchanged-scenes.ts';
import type { Brand } from '../../media-executor/src/brief-deck/brand.ts';
import { loadBriefPictures } from '../../media-executor/src/brief-deck/brief-pictures.ts';
import type { BriefPictures } from '../../media-executor/src/brief-deck/brief-pictures.ts';
import { deckJsonText, drawingIssues, makeDeck } from '../../media-executor/src/brief-deck/make-deck.ts';
import type { PictureFile } from '../../media-executor/src/brief-deck/make-deck.ts';
import { readPngSize } from '../../media-executor/src/slide-images.ts';
import { checkPlanFitsDeck } from '../../orchestrator/director/plan-edits.ts';
import { findAffectedScenes, findPossiblyStale } from '../../orchestrator/update/affected-scenes.ts';
import type { AffectedScene, PossiblyStale } from '../../orchestrator/update/affected-scenes.ts';
import { compareFacts } from '../../orchestrator/update/fact-changes.ts';
import type { FactChanges } from '../../orchestrator/update/fact-changes.ts';
import { findOutdatedSlides, findTouchedElements } from '../../orchestrator/update/touched-elements.ts';
import type { TouchedElement } from '../../orchestrator/update/touched-elements.ts';
import { updateDeck } from '../../orchestrator/update/update-deck.ts';
import type { ElementChange } from '../../orchestrator/update/update-deck.ts';
import { updatePlan } from '../../orchestrator/update/update-plan.ts';
import { planFileText, readDeckFile, readPlanFile, readWordsFile } from './edit-files.ts';
import { editNotes } from './edit-notes.ts';
import { RENDER_DEFAULTS, measurePictureFiles, measurePictures } from './job-manifest.ts';
import { withPlanLock } from './plan-lock.ts';
import { readBriefFile, refused, writeUpdate } from './update-files.ts';
import type { BriefFile, JobFiles, NewTexts, Refusal } from './update-files.ts';

export interface UpdateRequest {
  folder: string;
  briefPath: string;
  // A file with words for some scenes, or null.
  wordsPath: string | null;
  // The digest a preview printed; null only looks.
  confirmedDigest: string | null;
  // Runs just before plan.json is replaced. Tests use it to change the file at that moment.
  beforePlanReplace?: () => Promise<void>;
}

// What the update would change, for a person to read before saying yes.
export interface UpdatePreview {
  facts: FactChanges;
  elements: ElementChange[];
  keptBoxNames: string[];
  touched: TouchedElement[];
  affected: AffectedScene[];
  possiblyStale: PossiblyStale[];
  planBefore: VideoPlan;
}

// The same, once every scene has its words.
export interface ReadyUpdate extends UpdatePreview {
  digest: string;
  planAfter: VideoPlan;
  // Scenes that look the same frame by frame; see unchanged-scenes.ts.
  unchangedIds: string[];
  // Scenes with new words whose length and camera moves a person had chosen, so they stay.
  keptTimingIds: string[];
}

export type FolderUpdate =
  | { status: 'same_brief' }
  | { status: 'needs_words'; preview: UpdatePreview; sceneIds: string[] }
  | { status: 'ready'; update: ReadyUpdate }
  | { status: 'written'; update: ReadyUpdate; notes: string[] }
  | Refusal;

export async function updateFolder(request: UpdateRequest): Promise<FolderUpdate> {
  if (request.confirmedDigest === null) {
    return updateLockedFolder(request);
  }
  // Held from the first read to the last write, so no edit can slip in between.
  const locked = await withPlanLock(request.folder, () => updateLockedFolder(request));
  return locked.ok ? locked.value : refused(locked.issue.message);
}

async function updateLockedFolder(request: UpdateRequest): Promise<FolderUpdate> {
  const deckRead = await readDeckFile(request.folder);
  if (!deckRead.ok) {
    return refused(deckRead.issue.message);
  }
  const planRead = await readPlanFile(request.folder);
  if (!planRead.ok) {
    return refused(planRead.issue.message);
  }
  const briefRead = await readBriefFile(request.briefPath);
  if (briefRead.status === 'refused') {
    return briefRead;
  }
  const wordsRead = request.wordsPath === null ? null : await readWordsFile(request.wordsPath);
  if (wordsRead?.ok === false) {
    return refused(wordsRead.issue.message);
  }
  const words = new Map(Object.entries(wordsRead?.value ?? {}));
  const pictureLoading = await loadBriefPictures(briefRead.brief, request.briefPath);
  if (pictureLoading.status === 'refused') {
    return refused(...pictureLoading.issues.map((issue) => issue.message));
  }

  const files: JobFiles = { deck: deckRead.value, deckText: deckRead.text, plan: planRead.value, planText: planRead.text };
  const worked = await workOutUpdate(request.folder, files, { ...briefRead, pictures: pictureLoading.pictures }, words);
  if (worked.status !== 'worked_out') {
    return worked;
  }
  if (request.confirmedDigest === null) {
    return { status: 'ready', update: worked.update };
  }
  if (request.confirmedDigest !== worked.update.digest) {
    // The right digest is not printed: it must come from a preview that somebody read.
    return refused('This is not the update that was previewed: the brief, a picture, the words, deck.json or plan.json has changed since. Run without --apply and read the new preview.');
  }
  const refusal = await writeUpdate(request.folder, files, worked, request.beforePlanReplace);
  return refusal !== null ? refusal : { status: 'written', update: worked.update, notes: await worked.findNotes() };
}

// ── Working it out ───────────────────────────────────────────────────────────

interface WorkedOut extends NewTexts {
  status: 'worked_out';
  update: ReadyUpdate;
  // What in the folder still describes the earlier video. Looked for after writing.
  findNotes: () => Promise<string[]>;
}

async function workOutUpdate(folder: string, files: JobFiles, brief: BriefFile & { pictures: BriefPictures }, words: ReadonlyMap<string, string>): Promise<WorkedOut | Exclude<FolderUpdate, { status: 'ready' | 'written' }>> {
  const { deck, plan } = files;
  if (deck.brand === undefined || deck.source.format !== 'brief') {
    return refused('This video was not made from a brief. Only the slides of a brief can be updated; for a PowerPoint deck, change the deck and run decompose and plan again.');
  }
  const planIssues = checkPlanFitsDeck(plan, deck);
  if (planIssues.length > 0) {
    return refused(...planIssues.map((issue) => issue.message));
  }
  const factsBefore = FactListSchema.safeParse(deck.source.facts ?? []);
  if (!factsBefore.success) {
    return refused('The facts in deck.json cannot be read, so they cannot be compared with the new brief.');
  }
  const made = makeDeck({ brief: brief.brief, briefBytes: brief.bytes, briefFileName: brief.fileName, brand: brandOf(deck.brand), pictures: brief.pictures });
  if (made.status === 'made' && made.deck.id === deck.id) {
    return { status: 'same_brief' };
  }
  // Compiled first: it finds what is wrong with the folder before the update is blamed for it.
  const compiledBefore = await compileJob(folder, deck, plan);
  if ('problems' in compiledBefore) {
    return refused('This video cannot be rendered as it is now, so it cannot be updated:', ...compiledBefore.problems);
  }
  if (made.status === 'refused') {
    return refused(...made.issues.map((issue) => issue.message));
  }
  const deckUpdate = updateDeck(deck, made.deck);
  if (deckUpdate.status === 'refused') {
    return refused(...deckUpdate.issues.map((issue) => issue.message));
  }
  const pictureFiles = made.pictureFiles.filter((file) => placedPicturePathsOf(deckUpdate.deck).includes(file.path));
  const newSizes = sizesOf(pictureFiles);
  const drawing = await findDrawingProblems(folder, deckUpdate.deck, deck.brand, newSizes);
  if (drawing.length > 0) {
    return refused(...drawing);
  }

  const facts = { factsBefore: factsBefore.data, factsAfter: brief.brief.facts };
  const touched = findTouchedElements({ deckBefore: deck, deckAfter: deckUpdate.deck, ...facts });
  const outdated = findOutdatedSlides(deckUpdate.deck, touched);
  if (outdated.length > 0) {
    return refused(...outdated.map((issue) => issue.message));
  }
  const affected = findAffectedScenes(plan, deckUpdate.deck, touched);
  const previewWith = (planShown: VideoPlan, rewrittenIds: string[]): UpdatePreview => ({
    facts: compareFacts(facts.factsBefore, facts.factsAfter),
    elements: deckUpdate.changes,
    keptBoxNames: deckUpdate.keptBoxNames,
    touched,
    affected,
    possiblyStale: findPossiblyStale({ plan: planShown, deck: deckUpdate.deck, touched, ...facts, rewrittenIds: new Set(rewrittenIds) }),
    planBefore: plan,
  });

  const planUpdate = await updatePlan({ plan, deckBefore: deck, deckAfter: deckUpdate.deck, changes: deckUpdate.changes, touched, affected, words });
  if (planUpdate.status === 'refused') {
    return refused(...planUpdate.issues.map((issue) => issue.message));
  }
  if (planUpdate.status === 'needs_words') {
    const rewrittenIds = affected.filter((scene) => scene.wordsAtRisk).map((scene) => scene.sceneId);
    return { status: 'needs_words', preview: previewWith(plan, rewrittenIds), sceneIds: planUpdate.sceneIds };
  }
  const planAfter = planUpdate.edited.plan;
  const compiledAfter = await compileJob(folder, deckUpdate.deck, planAfter, newSizes);
  if ('problems' in compiledAfter) {
    return refused(...compiledAfter.problems);
  }
  const newPlan = planFileText(planAfter);
  if (!newPlan.ok) {
    return refused(newPlan.issue.message);
  }
  const newDeckText = deckJsonText(deckUpdate.deck);
  const update: ReadyUpdate = {
    ...previewWith(planAfter, []),
    digest: digestOf([files.deckText, files.planText, newDeckText, newPlan.text]),
    planAfter,
    unchangedIds: unchangedSceneIds(compiledBefore.manifest, compiledAfter.manifest),
    keptTimingIds: planUpdate.keptTimingIds,
  };
  const findNotes = () => editNotes(folder, plan, planUpdate.edited, { reassemble: true, leaveOutKeptTiming: true });
  return { status: 'worked_out', update, newDeckText, newPlanText: newPlan.text, pictureFiles, findNotes };
}

// ── The pictures on the slides ───────────────────────────────────────────────

function placedPicturePathsOf(deck: Deck): string[] {
  return Object.values(deck.elements).flatMap(({ role, raster }) => (role === 'picture' && typeof raster?.path === 'string' ? [raster.path] : []));
}

// A preview writes nothing, so a new picture is measured before it is in the folder.
function sizesOf(files: PictureFile[]): Map<string, PictureSize> {
  return new Map(files.flatMap(({ path, png }) => {
    const size = readPngSize(png);
    return size === null ? [] : [[path, size] as const];
  }));
}

// The logo is a file of its own that an update never touches, so it is left out here; updateDeck
// keeps the deck's own brand, logo included.
function brandOf({ name, colors, font_family: fontFamily }: DeckBrand): Brand {
  return { name, colors, fontFamily, logo: null };
}

// makeDeck has drawn the slides as the brief gives them. Here they are drawn with the boxes and
// texts that were changed by hand, which may leave less room.
async function findDrawingProblems(folder: string, deck: Deck, brand: DeckBrand, newSizes: ReadonlyMap<string, PictureSize>): Promise<string[]> {
  const inFolder = await measurePictureFiles(folder, placedPicturePathsOf(deck));
  const pictureSizes = new Map([...inFolder.sizes, ...newSizes]);
  return deck.units.flatMap((unit) => {
    const elements = unit.element_ids.flatMap((id) => deck.elements[id] ?? []);
    return drawingIssues(elements, unit.index, brand, pictureSizes).map((issue) => issue.message);
  });
}

// Without the voice: it is recorded after the update, and only for the scenes that need it.
async function compileJob(folder: string, deck: Deck, plan: VideoPlan, newSizes: ReadonlyMap<string, PictureSize> = new Map()): Promise<{ manifest: RenderManifest } | { problems: string[] }> {
  const pictures = await measurePictures(folder, deck, plan);
  const { burnedCaptions, watermarkText } = RENDER_DEFAULTS;
  const compiled = compileManifest({ deck, plan, pictureSizes: new Map([...pictures.sizes, ...newSizes]), metrics: await loadCaptionFontMetrics(), options: { burnedCaptions, watermarkText } });
  return compiled.status === 'ready' ? { manifest: compiled.manifest } : { problems: compiled.issues.map((issue) => issue.message) };
}

// Of the files as they are and as they would be, so a yes counts for one exact change.
function digestOf(texts: string[]): string {
  return createHash('sha256').update(JSON.stringify(texts)).digest('hex');
}
