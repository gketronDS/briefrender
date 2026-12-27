// Finds a quote in the passage it is said to come from. A model copies text almost exactly: it
// may join lines, or type a straight quotation mark for a curly one. Those differences are
// allowed; any other is not. What is returned is the source's own wording, never the model's.
import { statedNumbers } from './numbers-in-text.ts';
import type { StatedNumber } from './numbers-in-text.ts';

const SAME_SIGN: Readonly<Record<string, string>> = {
  '\u2018': "'",
  '\u2019': "'",
  '\u201c': '"',
  '\u201d': '"',
  '\u2010': '-',
  '\u2011': '-',
  '\u2013': '-',
  '\u2014': '-',
  '\u2212': '-',
};
const SIGN_WITH_A_TWIN = new RegExp(`[${Object.keys(SAME_SIGN).join('')}]`, 'g');
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
// Written without spaces, so a word's edge cannot be seen.
const WITHOUT_SPACES = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}]/u;

// The source's words on one line. Quotes are kept, shown and compared in this form.
export function onOneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

// The same, as long, but with the special space inside "1 250" kept: it says that this is one number.
function onOneLineWithNumbers(text: string): string {
  return text.replace(/(?<=\d)([\u00a0\u202f])(?=\d)|\s+/g, (_, numberSpace: string | undefined) => numberSpace ?? ' ').trim();
}

// As long as the text it is given, so that a position in one is the same position in the other.
function withPlainSigns(text: string): string {
  return text.replace(SIGN_WITH_A_TWIN, (sign) => SAME_SIGN[sign] ?? sign);
}

export interface QuotePlace {
  start: number;
  end: number;
}

// Where the passage, on one line, holds these words as whole words and whole numbers.
export function quotePlaces(quote: string, passageText: string): QuotePlace[] {
  const source = onOneLineWithNumbers(passageText);
  // Compared without the special spaces, which a model types as plain ones.
  const passage = onOneLine(withPlainSigns(source));
  const wanted = withPlainSigns(onOneLine(quote));
  if (wanted === '') {
    return [];
  }
  const places: QuotePlace[] = [];
  let numbers: StatedNumber[] | null = null;
  for (let start = passage.indexOf(wanted); start !== -1; start = passage.indexOf(wanted, start + 1)) {
    const end = start + wanted.length;
    if (cutsAWord(passage, start) || cutsAWord(passage, end)) {
      continue;
    }
    numbers ??= statedNumbers(source);
    // "5%" stands in "95%", "-5%" and "0.5%", but none of them says "5%".
    if (!numbers.some((number) => isInside(start, number) || isInside(end, number))) {
      places.push({ start, end });
    }
  }
  return places;
}

// The passage's own words for this quote, or null when it does not hold them.
export function findQuote(quote: string, passageText: string): string | null {
  const [place] = quotePlaces(quote, passageText);
  return place === undefined ? null : onOneLineWithNumbers(passageText).slice(place.start, place.end);
}

function cutsAWord(text: string, position: number): boolean {
  const before = [...text.slice(Math.max(0, position - 2), position)].at(-1) ?? '';
  const after = [...text.slice(position, position + 2)][0] ?? '';
  const isBetweenSigns = WITHOUT_SPACES.test(before) || WITHOUT_SPACES.test(after);
  return !isBetweenSigns && LETTER_OR_DIGIT.test(before) && LETTER_OR_DIGIT.test(after);
}

function isInside(position: number, number: StatedNumber): boolean {
  return number.start < position && position < number.end;
}
