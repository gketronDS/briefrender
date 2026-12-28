// How much of the narration a person changed between the draft and the plan that is rendered.
//
// It compares the two texts instead of counting edits, so it does not matter how the words were
// changed: with the `edit` command, on the script editor page or in a text editor. The draft's
// sentences are kept as fingerprints (short hashes), never as text.
import { createHash } from 'node:crypto';
import type { Scene, VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { pythonSplitWhitespace, splitSentences } from './python-text.ts';

export interface DraftScene {
  id: string;
  // One for each sentence.
  fingerprints: string[];
}

// The part of a plan that is compared.
type Narrated = { scenes: (Pick<Scene, 'id'> & { narration: Pick<Scene['narration'], 'text'> })[] };

// The names are those the trace shows. docs/tracing-with-langfuse.md explains each.
export interface DraftComparison {
  draft_sentences: number;
  kept_sentences: number;
  rewritten_sentences: number;
  removed_sentences: number;
  added_sentences: number;
  // Left out when the draft had no sentence.
  share_kept?: number;
  // The scenes that are in the draft, in the final plan or in both.
  scenes: number;
  scenes_touched: number;
}

const FINGERPRINT_HEX_DIGITS = 16;

// Spacing does not count, nor how an accent is stored (as part of the letter or after it): neither
// is heard, and an editor may change both.
function sentenceFingerprint(sentence: string): string {
  const words = pythonSplitWhitespace(sentence.normalize('NFC')).join(' ');
  return createHash('sha256').update(words).digest('hex').slice(0, FINGERPRINT_HEX_DIGITS);
}

// Sentences end where the fact check ends them.
export function draftScenes(plan: Narrated): DraftScene[] {
  return plan.scenes.map((scene) => ({
    id: scene.id,
    fingerprints: splitSentences(scene.narration.text).map(sentenceFingerprint),
  }));
}

export function compareWithDraft(draft: DraftScene[], finalPlan: Narrated): DraftComparison {
  const draftById = fingerprintsById(draft);
  const finalById = fingerprintsById(draftScenes(finalPlan));
  const sceneIds = new Set([...draftById.keys(), ...finalById.keys()]);

  const totals = { draft: 0, kept: 0, rewritten: 0, removed: 0, added: 0, scenesTouched: 0 };
  for (const sceneId of sceneIds) {
    const draftSentences = draftById.get(sceneId) ?? [];
    const finalSentences = finalById.get(sceneId) ?? [];
    const keptCount = countShared(draftSentences, finalSentences);
    const missingCount = draftSentences.length - keptCount;
    const newCount = finalSentences.length - keptCount;
    // Nobody can tell which new sentence stands for which missing one, so they are only paired
    // by number.
    const rewrittenCount = Math.min(missingCount, newCount);

    totals.draft += draftSentences.length;
    totals.kept += keptCount;
    totals.rewritten += rewrittenCount;
    totals.removed += missingCount - rewrittenCount;
    totals.added += newCount - rewrittenCount;
    totals.scenesTouched += missingCount + newCount > 0 ? 1 : 0;
  }

  return {
    draft_sentences: totals.draft,
    kept_sentences: totals.kept,
    rewritten_sentences: totals.rewritten,
    removed_sentences: totals.removed,
    added_sentences: totals.added,
    ...(totals.draft > 0 ? { share_kept: totals.kept / totals.draft } : {}),
    scenes: sceneIds.size,
    scenes_touched: totals.scenesTouched,
  };
}

function fingerprintsById(scenes: DraftScene[]): Map<string, string[]> {
  return new Map(scenes.map((scene) => [scene.id, scene.fingerprints]));
}

// How many sentences both lists hold. One that is there twice counts twice.
function countShared(first: string[], second: string[]): number {
  const unmatched = new Map<string, number>();
  for (const fingerprint of first) {
    unmatched.set(fingerprint, (unmatched.get(fingerprint) ?? 0) + 1);
  }
  let sharedCount = 0;
  for (const fingerprint of second) {
    const left = unmatched.get(fingerprint) ?? 0;
    if (left > 0) {
      sharedCount += 1;
      unmatched.set(fingerprint, left - 1);
    }
  }
  return sharedCount;
}
