// How much one request of the story step may carry, in bytes, because a request is priced and
// refused by its bytes (token-estimate.ts: at most 100,000). The parts of the largest request, a
// second proposal, add up to less than that; preview-story.test.ts checks it.
import type { StageSettings } from '../director/plan-settings.ts';

// About 17,000 words of English. A longer source is first searched for the passages that matter.
export const MAX_MATERIAL_BYTES = 68_000;
export const MAX_GAPS_BYTES = 2_000;
export const MAX_PREVIOUS_STORY_BYTES = 12_000;
export const MAX_PROBLEMS_BYTES = 5_000;
export const MAX_CLAIMS_BYTES = 68_000;

// Fewer than story.json allows, so that a second reading of all of it fits in one request.
export const MAX_PROPOSED_POINTS = 7;
export const MAX_PROPOSED_QUOTES = 2;
export const MAX_SELECTED_PASSAGES = 40;

export interface StorySettings {
  select: StageSettings;
  propose: StageSettings;
  check: StageSettings;
}

export function defaultStorySettings(): StorySettings {
  return {
    // Many short yes-or-no choices over much text: the smallest model keeps a long source cheap.
    select: { model: 'claude-haiku-5-5', maxTokens: 1_024 },
    // One call decides what the video says.
    propose: { model: 'claude-sonnet-5-5', maxTokens: 6_000 },
    // It has to notice a missing condition or a cause nobody claimed.
    check: { model: 'claude-sonnet-5-5', maxTokens: 3_000 },
  };
}

export function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

// The start of the text, in whole characters, with '…' when some were cut.
export function clippedToBytes(text: string, maxBytes: number): string {
  if (byteLength(text) <= maxBytes) {
    return text;
  }
  const mark = '…';
  let kept = '';
  let keptBytes = byteLength(mark);
  for (const character of text) {
    keptBytes += byteLength(character);
    if (keptBytes > maxBytes) {
      break;
    }
    kept += character;
  }
  return kept + mark;
}
