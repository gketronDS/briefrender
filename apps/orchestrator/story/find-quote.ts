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

// The source's words on one line. Quotes are kept, shown and compared in this form.
export function onOneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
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
  const passage = withPlainSigns(onOneLine(passageText));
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
    numbers ??= statedNumbers(passage);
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
  return place === undefined ? null : onOneLine(passageText).slice(place.start, place.end);
}

function cutsAWord(text: string, position: number): boolean {
  const before = [...text.slice(Math.max(0, position - 2), position)].at(-1) ?? '';
  const after = [...text.slice(position, position + 2)][0] ?? '';
  return LETTER_OR_DIGIT.test(before) && LETTER_OR_DIGIT.test(after);
}

function isInside(position: number, number: StatedNumber): boolean {
  return number.start < position && position < number.end;
}
