// What a slide or a fact said before the update, and where a text still says it.
import { placesOf } from './swap-words.ts';

const NUMBER = /\d+(?:[.,]\d+)*/g;
const IS_NUMBER = /^-?\d+(?:[.,]\d+)*$/;
const SHORT_NUMBER_WORDS = new Set(['one', 'two', 'six', 'ten']);

// "1,318" and "1318" are the same number, and "Four" is the same word as "four".
function normalized(text: string): string {
  return text.toLowerCase().replace(/(\d)[,\u00a0\u202f](?=\d{3}(?!\d))/g, '$1');
}

// Whether a text says these words, however they are written. This finds more than placesOf does:
// here a miss would leave a false statement in the video, while a needless hit only makes a
// person read one line more. So "95" is also found in "95ms".
export function mentions(words: string, text: string): boolean {
  const [soughtWords, wholeText] = [normalized(words), normalized(text)];
  if (!IS_NUMBER.test(soughtWords)) {
    return placesOf(soughtWords, wholeText).length > 0;
  }
  const escaped = soughtWords.replaceAll('.', '\\.');
  return new RegExp(`(?<![\\p{L}\\p{N}_]|\\d[.,])${escaped}(?![\\d_]|[.,]\\d)`, 'u').test(wholeText);
}

// The numbers a text said that its new version no longer says. The 3 of "Q3" is part of a name,
// not a number, and `mentions` does not find it either.
export function numbersGone(textBefore: string, textAfter: string): string[] {
  const numbers = textBefore.match(NUMBER) ?? [];
  return [...new Set(numbers)].filter((number) => mentions(number, textBefore) && !mentions(number, textAfter));
}

// Whether finding these words elsewhere means anything: "is" and "the" stand everywhere. Only for
// words taken out of a sentence. The value of a fact always counts, also "May" or "no".
export function isTelling(words: string): boolean {
  const singleWords = words.toLowerCase().split(/\s+/);
  return /\d/.test(words) || singleWords.some((word) => word.length > 3 || SHORT_NUMBER_WORDS.has(word));
}
