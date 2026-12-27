// One update of a job folder to a new brief: works out the new deck.json and plan.json in
// memory, and writes them only when the caller names the digest of exactly this update.
import { createHash } from 'node:crypto';
import type { Deck, DeckBrand } from '../../../packages/contracts/src/deck.ts';
import { FactListSchema } from '../../../packages/contracts/src/drawn-deck.ts';
import type { RenderManifest } from '../../../packages/contracts/src/render-manifest.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { compileManifest } from '../../../packages/render/src/compile-manifest.ts';
import { loadCaptionFontMetrics } from '../../../packages/render/src/font-metrics.ts';
import { unchangedSceneIds } from '../../../packages/render/src/unchanged-scenes.ts';
import type { Brand } from '../../media-executor/src/brief-deck/brand.ts';
import { deckIdOf, deckJsonText, drawingIssues, makeDeck } from '../../media-executor/src/brief-deck/make-deck.ts';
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
import { RENDER_DEFAULTS, measurePictures } from './job-manifest.ts';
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
