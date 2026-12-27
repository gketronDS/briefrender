// The numbers a sentence states, so that one the source never gave can be found. It compares
// digits only: "three" or "twice" is left to the second reading (story-check.ts).
const NUMBER = /\d+(?:[.,\u00a0\u202f]\d+)*/g;
// "1,250" and "1 250": groups of three digits. "0,5" and "1.25" are decimals.
const THOUSANDS = /^\d{1,3}(?:([,\u00a0\u202f])\d{3})(?:\1\d{3})*(?:\.\d+)?$/;
const PERCENT_AFTER = /^\s?(?:%|per\s?cent\b|percentage\b)/i;

interface StatedNumber {
  // As written, for messages.
  shown: string;
  // One spelling per value, with '%' when it is a percentage.
  value: string;
}

function statedNumbers(text: string): StatedNumber[] {
  return [...text.matchAll(NUMBER)].map((match) => {
    const isPercent = PERCENT_AFTER.test(text.slice(match.index + match[0].length));
    const digits = THOUSANDS.test(match[0]) ? match[0].replace(/[,\u00a0\u202f]/g, '') : match[0].replace(',', '.');
    // "2.50" and "2.5" are one value; "1.2.3" is a version and stays as written.
    const plain = /^\d+\.\d+$/.test(digits) ? digits.replace(/0+$/, '').replace(/\.$/, '') : digits;
    const suffix = isPercent ? '%' : '';
    return { shown: `${match[0]}${suffix}`, value: `${plain}${suffix}` };
  });
}

// The numbers of the text that none of the quotes gives in the same value and kind.
export function numbersNotIn(text: string, quotes: readonly string[]): string[] {
  const given = new Set(quotes.flatMap((quote) => statedNumbers(quote).map((number) => number.value)));
  const missing = statedNumbers(text).filter((number) => !given.has(number.value));
  return [...new Set(missing.map((number) => number.shown))];
}
