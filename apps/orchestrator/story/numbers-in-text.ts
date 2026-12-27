// The numbers a sentence states, so that one the source never gave can be found. A number is read
// with all that belongs to its value: a minus sign, "%", "million", "x", a power of ten. It reads
// digits only: "three" or "twice" is left to the second reading (second-reading.ts).
//
// Where a spelling could mean two values, the two are told apart: a true number refused costs one
// statement, and a false one that passes ends up in the video.

// Groups: the sign, then the digits. A hyphen after a letter or digit ("GPT-5", "10-20") is no
// sign. "1 250" is one number, and so is ".5".
const NUMBER = /((?<![\p{L}\p{N}])[-\u2010-\u2013\u2212]\p{Sc}?|\p{Sc}[-\u2212])?(\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?!\d)(?:\.\d+)?|\d+(?:[.,]\d+)*|(?<![\p{L}\p{N}.])\.\d+)/gu;
const THOUSANDS = /^\d{1,3}(?:([, \u00a0\u202f])\d{3})(?:\1\d{3})*(?:\.\d+)?$/;
// 1.25 in English and 1250 in German, so it equals only itself.
const COULD_BE_THOUSANDS = /^[1-9]\d{0,2}\.\d{3}$/;

// What can stand after the digits and change the value. The first that fits counts.
const SUFFIXES: readonly { pattern: RegExp; unit?: string; scale?: number }[] = [
  { pattern: /^\s?(?:percentage[ -]points?\b|pp\b)/i, unit: 'pp' },
  { pattern: /^\s?(?:%|per\s?cent\b|percentage\b)/i, unit: '%' },
  { pattern: /^(?:k\b|\s?thousands?\b)/i, scale: 1e3 },
  { pattern: /^\s?(?:mn|millions?)\b/i, scale: 1e6 },
  { pattern: /^\s?(?:bn|billions?)\b/i, scale: 1e9 },
  { pattern: /^\s?(?:tn|trillions?)\b/i, scale: 1e12 },
  { pattern: /^(?:e[+-]?\d+|\^-?\d+|\s?[x\u00d7*]\s?10\s?\^?-?\d+)/i },
  { pattern: /^(?:\s?[x\u00d7](?![\p{L}\p{N}])|\s?times\b|[ -]?fold\b)/iu, unit: 'x' },
];
// "$5m" is money in millions; "5m" may be metres.
const SHORT_SCALES: Readonly<Record<string, number>> = { m: 1e6, b: 1e9 };

export interface StatedNumber {
  // As written, for messages.
  shown: string;
  // One spelling per value and unit.
  value: string;
  // Where it stands in the text, with its sign and what belongs to it.
  start: number;
  end: number;
}

export function statedNumbers(text: string): StatedNumber[] {
  return [...text.matchAll(NUMBER)].map((match) => {
    const [whole, sign = '', digits = ''] = match;
    const afterDigits = match.index + whole.length;
    const { suffix, unit, scale } = readSuffix(text, afterDigits, match.index + sign.length);
    const end = afterDigits + suffix.length;
    const minus = sign === '' ? '' : '-';
    return { shown: text.slice(match.index, end), value: `${minus}${plainDigits(digits, scale)}${unit}`, start: match.index, end };
  });
}

function readSuffix(text: string, start: number, digitsStart: number): { suffix: string; unit: string; scale: number } {
  // No suffix is longer than this, and a source's text is read here again for every number.
  const rest = text.slice(start, start + 30);
  const shortScale = /^[mb](?![\p{L}\p{N}])/iu.exec(rest)?.[0];
  if (shortScale !== undefined) {
    const isMoney = /\p{Sc}\s?$/u.test(text.slice(Math.max(0, digitsStart - 2), digitsStart));
    return isMoney
      ? { suffix: shortScale, unit: '', scale: SHORT_SCALES[shortScale.toLowerCase()] ?? 1 }
      : { suffix: shortScale, unit: shortScale, scale: 1 };
  }
  for (const { pattern, unit, scale } of SUFFIXES) {
    const suffix = pattern.exec(rest)?.[0];
    if (suffix !== undefined) {
      // A power of ten has neither: it is compared as it is written.
      return { suffix, unit: unit ?? (scale === undefined ? suffix.toLowerCase().replace(/\s/g, '') : ''), scale: scale ?? 1 };
    }
  }
  return { suffix: '', unit: '', scale: 1 };
}

function plainDigits(digits: string, scale: number): string {
  const joined = THOUSANDS.test(digits) ? digits.replace(/[, \u00a0\u202f]/g, '') : digits.replace(/^(\d+),(\d+)$/, '$1.$2');
  const isOneNumber = /^\d*\.?\d+$/.test(joined);
  if (scale !== 1 && isOneNumber) {
    // Twelve digits, so that 1.1 million is 1100000 and not 1100000.0000000001.
    return String(Number((Number(joined) * scale).toPrecision(12)));
  }
  // "1.2.3" is a version and stays as it is written.
  if (!isOneNumber || !joined.includes('.') || COULD_BE_THOUSANDS.test(joined)) {
    return joined;
  }
  // "2.50" and "2.5" are one value, and so are ".5" and "0.5".
  return joined.replace(/^\./, '0.').replace(/0+$/, '').replace(/\.$/, '');
}

// The numbers of the text that none of the quotes gives in the same value and kind.
export function numbersNotIn(text: string, quotes: readonly string[]): string[] {
  const given = new Set(quotes.flatMap((quote) => statedNumbers(quote).map((number) => number.value)));
  const missing = statedNumbers(text).filter((number) => !given.has(number.value));
  return [...new Set(missing.map((number) => number.shown))];
}
