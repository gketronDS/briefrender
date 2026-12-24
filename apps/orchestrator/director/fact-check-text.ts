// How the fact check compares two texts: the reference's `_norm`, `_numbers_in`,
// `_answers_match` and `_near_verbatim`, with the same results. The reference compares every
// pair of texts from scratch; here each text is prepared once, because one narration is
// compared with many pieces of evidence.
//
// "Letter", "digit" and lower case come from Node's Unicode tables, and the reference's from
// Python 3.13's. They agree on every character except those added to Unicode after 15.1.
import { PYTHON_WHITESPACE, pythonStrip } from './python-text.ts';

// Everything outside Python's `\w`, which is letters, numbers of every kind and '_'.
// Combining marks are not in `\w`, so a decomposed 'é' falls apart into 'e' and a space.
const NON_WORD_RUN = /[^\p{L}\p{N}_]+/gu;

// Lower case, punctuation turned into spaces, one space between words.
export function normalizeForMatching(text: string): string {
  const words = text.toLowerCase().replace(NON_WORD_RUN, ' ');
  return pythonStrip(words);
}

// A number as people write it: '$1,200', '45%', '3.5M', '1.2 k'. The groups are the whole
// part, the fraction and the suffix. The reference matches without regard to case, and
// Python then lets K (the Kelvin sign) stand for 'k', and four special letters count as
// a-z after a suffix. JavaScript folds case differently, so each letter is written out.
// Linear time: after the first digit every part is optional, so a match never has to retry.
const NUMBER_TOKEN = new RegExp(
  `[$€£]?(\\p{Nd}[\\p{Nd},]*)(\\.\\p{Nd}+)?${PYTHON_WHITESPACE.source}?(?:([kKmMbB\\u212a])(?![a-zA-Z\\u0130\\u0131\\u017f\\u212a])|%)?`,
  'gu',
);

const SUFFIX_MULTIPLIERS: Readonly<Record<string, number>> = { k: 1e3, m: 1e6, b: 1e9 };

// Every number in the text, in order. No minus sign, number word or exponent is read.
export function numbersIn(text: string): number[] {
  const numbers: number[] = [];
  for (const match of text.matchAll(NUMBER_TOKEN)) {
    const wholePart = (match[1] ?? '').replaceAll(',', '');
    const fractionPart = match[2] ?? '';
    const suffix = (match[3] ?? '').toLowerCase();
    const multiplier = SUFFIX_MULTIPLIERS[suffix] ?? 1;
    numbers.push(Number(asciiDigits(wholePart + fractionPart)) * multiplier);
  }
  return numbers;
}

const NON_ASCII_DIGIT = /[^\x00-\x7f]/gu;
const DECIMAL_DIGIT = /^\p{Nd}$/u;

// Python's float() reads the decimal digits of every script; Number() reads only 0 to 9.
function asciiDigits(text: string): string {
  return text.replace(NON_ASCII_DIGIT, (digit) => String(digitValue(digit)));
}

// Unicode lays out each script's digits as ten characters in a row, from zero to nine. Some
// such rows touch, so the digit's value is the number of digits just before it, modulo 10.
function digitValue(digit: string): number {
  const codePoint = digit.codePointAt(0) ?? 0;
  let digitsBefore = 0;
  while (DECIMAL_DIGIT.test(String.fromCodePoint(codePoint - digitsBefore - 1))) {
    digitsBefore += 1;
  }
  return digitsBefore % 10;
}
