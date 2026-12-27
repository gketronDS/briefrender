// A pull request's title as a point on a slide. The title is its author's own words: nothing is
// added to them, and what they claim is not checked. Only what a slide cannot show or a viewer
// does not need is taken away.
import { fitsAsPoint, undrawableInAPoint } from '../../../../packages/render/src/slide/layout.ts';

// 'feat(cli): ', 'fix: ', 'docs!: '. Words for developers. 'revert: ' is not among them, because
// without it the title would say the opposite.
const CHANGE_KIND = /^(?:feat|fix|docs|chore|refactor|perf|test|tests|build|ci|style)(?:\([^)]*\))?!?:\s*/i;

const NO_USABLE_TITLE = 'A change whose title cannot be shown here';

// A brief's own limit for a point.
const MAX_POINT_LENGTH = 90;

// The title on one line, without what no slide can draw. A symbol such as an emoji is dropped. A
// title that would lose a letter is not used at all: what is left could say something else.
export function plainTitle(title: string): string {
  const oneLine = title.normalize('NFC').replaceAll('`', '').replace(/[\p{Z}\p{Cc}]+/gu, ' ');
  const undrawable = undrawableInAPoint(oneLine);
  if (undrawable.some((character) => /[\p{L}\p{N}]/u.test(character))) {
    return NO_USABLE_TITLE;
  }
  const dropped = new Set(undrawable);
  const drawable = [...oneLine].filter((character) => !dropped.has(character)).join('');
  const words = drawable.replace(/ +/g, ' ').trim().replace(CHANGE_KIND, '').replace(/\.$/, '');
  if (!/[\p{L}\p{N}]/u.test(words)) {
    return NO_USABLE_TITLE;
  }
  return words.charAt(0).toUpperCase() + words.slice(1);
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
