// A pull request's title as a point on a slide. The title is its author's own words: nothing is
// added to them, and what they claim is not checked. Only what a slide cannot show or a viewer
// does not need is taken away.
import { fitsAsPoint, undrawableInAPoint } from '../../../../packages/render/src/slide/layout.ts';

// 'feat(cli): ', 'chore: ', 'docs!: '. Words for developers, which are left out.
const DROPPED_KIND = /^(?:feat|docs|chore|refactor|build|ci|style)(?:\([^)]*\))?!?:\s*/i;

// After these the title often names the problem: without its first word, 'fix: customers are
// charged twice' would announce the bug. Only the part in brackets is left out.
const KEPT_KIND = /^(fix|perf|tests?|revert)(?:\([^)]*\))?!?:\s*/i;

// Decoration, with the invisible characters that join emoji. Any other character that a slide
// cannot draw may carry meaning, as in 'use ✓ not ✗'.
const DECORATION = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Cf}\uFE0F]/u;

const NO_USABLE_TITLE = 'A change whose title cannot be shown here';

// A brief's own limit for a point.
const MAX_POINT_LENGTH = 90;

// The title on one line, without the emoji that no slide can draw. A title that would
// lose anything else is not used at all: what is left could say something else.
export function plainTitle(title: string): string {
  const oneLine = title.normalize('NFC').replaceAll('`', '').replace(/[\p{Z}\p{Cc}]+/gu, ' ');
  const undrawable = undrawableInAPoint(oneLine);
  if (undrawable.some((character) => !DECORATION.test(character))) {
    return NO_USABLE_TITLE;
  }
  const dropped = new Set(undrawable);
  const drawable = [...oneLine].filter((character) => !dropped.has(character)).join('');
  const whole = drawable.replace(/ +/g, ' ').trim().replace(/(?<!\.)\.$/, '');
  const keptKind = KEPT_KIND.exec(whole)?.[1];
  const words = whole.replace(DROPPED_KIND, '').replace(KEPT_KIND, '');
  if (!/[\p{L}\p{N}]/u.test(words)) {
    return NO_USABLE_TITLE;
  }
  if (keptKind !== undefined) {
    return `${withCapital(keptKind.toLowerCase())}: ${words}`;
  }
  // A title without such a prefix starts as its author wrote it, so 'iOS' and 'npm' stay.
  return words === whole ? whole : withCapital(words);
}

function withCapital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// 'Run the tests on every change (#126)', with the title cut at a word when it is too long.
export function titlePoint(title: string, number: number): string {
  const suffix = `(#${number})`;
  const words = plainTitle(title);
  const whole = `${words} ${suffix}`;
  if (fits(whole)) {
    return whole;
  }
  // No longer text can fit, so the search for the cut starts there.
  let kept = [...words].slice(0, MAX_POINT_LENGTH).join('');
  while (kept !== '') {
    kept = withoutLastWord(kept);
    const shortened = `${kept}… ${suffix}`;
    if (fits(shortened)) {
      return shortened;
    }
  }
  return `${NO_USABLE_TITLE} ${suffix}`;
}

function fits(text: string): boolean {
  return text.length <= MAX_POINT_LENGTH && fitsAsPoint(text);
}

// One very long word is cut by the letter.
function withoutLastWord(text: string): string {
  const lastSpace = text.lastIndexOf(' ');
  return lastSpace > 0 ? text.slice(0, lastSpace) : [...text].slice(0, -1).join('');
}
