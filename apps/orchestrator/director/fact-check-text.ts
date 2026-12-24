// How the fact check compares two texts: the reference's `_norm`, `_numbers_in`,
// `_answers_match` and `_near_verbatim`, with the same results. The reference compares every
// pair of texts from scratch; here each text is prepared once, because one narration is
// compared with many pieces of evidence.
//
// "Letter", "digit" and lower case come from Node's Unicode tables, and the reference's from
// Python 3.13's. They agree on every character except those added to Unicode after 15.1.
import { PYTHON_WHITESPACE, pythonStrip } from './python-text.ts';

// Two numbers count as equal when they differ by at most 1% of the larger one.
export const NUMBER_TOLERANCE = 0.01;
// Or by at most this much, so that zero can equal something.
const ABSOLUTE_TOLERANCE = 1e-9;
// The share of a sentence's different words that must be in the evidence.
export const NEAR_VERBATIM_OVERLAP = 0.7;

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

// Python's `math.isclose(a, b, rel_tol=0.01, abs_tol=1e-9)`.
export function numbersClose(first: number, second: number): boolean {
  if (first === second) {
    return true;
  }
  if (!Number.isFinite(first) || !Number.isFinite(second)) {
    return false;
  }
  const difference = Math.abs(first - second);
  const largest = Math.max(Math.abs(first), Math.abs(second));
  return difference <= NUMBER_TOLERANCE * largest || difference <= ABSOLUTE_TOLERANCE;
}

// A narration made ready to be searched for many pieces of evidence.
export interface SearchableNarration {
  isBlank: boolean;
  normalized: string;
  // Ascending, so that the closest number is found without looking at all of them.
  sortedNumbers: Float64Array;
}

export function searchableNarration(text: string): SearchableNarration {
  return {
    isBlank: pythonStrip(text) === '',
    normalized: normalizeForMatching(text),
    sortedNumbers: Float64Array.from(numbersIn(text)).sort(),
  };
}

// Whether the narration states the expected text: one contains the other once both are
// normalized (even inside a word or a longer number), or every number of the expected text
// has a close number somewhere in the narration.
export function narrationStates(expected: string, narration: SearchableNarration): boolean {
  if (narration.isBlank) {
    return false;
  }
  if (eitherContainsTheOther(normalizeForMatching(expected), narration.normalized)) {
    return true;
  }
  const expectedNumbers = numbersIn(expected);
  if (expectedNumbers.length === 0) {
    return false;
  }
  return expectedNumbers.every((expectedNumber) => hasCloseNumber(narration.sortedNumbers, expectedNumber));
}

// Two normalized texts; an empty one contains nothing and is contained in nothing.
function eitherContainsTheOther(first: string, second: string): boolean {
  if (first === '' || second === '') {
    return false;
  }
  return first.length <= second.length ? containsText(second, first) : containsText(first, second);
}

// Up to this length String.includes is both safe and the fastest choice.
const SHORT_TEXT_LENGTH = 16;

// The same answer as `text.includes(wanted)`, in time that grows with the sum of the two
// lengths. String.includes can take their product when both repeat a few letters, which let
// a small plan run for minutes. This is the Knuth-Morris-Pratt search: after a mismatch it
// never goes back in `text`, but falls back to the longest part of `wanted` still matching.
export function containsText(text: string, wanted: string): boolean {
  if (wanted.length <= SHORT_TEXT_LENGTH) {
    return text.includes(wanted);
  }
  const fallbackLengths = repeatedStartLengths(wanted);
  let matchedLength = 0;
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    while (matchedLength > 0 && wanted.charCodeAt(matchedLength) !== unit) {
      matchedLength = fallbackLengths[matchedLength - 1] ?? 0;
    }
    if (wanted.charCodeAt(matchedLength) === unit) {
      matchedLength += 1;
    }
    if (matchedLength === wanted.length) {
      return true;
    }
  }
  return false;
}

// For each position, how long an ending of the text up to there is also its beginning:
// for 'abcab' that is 0, 0, 0, 1, 2.
function repeatedStartLengths(text: string): Int32Array {
  const lengths = new Int32Array(text.length);
  let matchedLength = 0;
  for (let index = 1; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    while (matchedLength > 0 && text.charCodeAt(matchedLength) !== unit) {
      matchedLength = lengths[matchedLength - 1] ?? 0;
    }
    if (text.charCodeAt(matchedLength) === unit) {
      matchedLength += 1;
    }
    lengths[index] = matchedLength;
  }
  return lengths;
}

// Closeness only gets worse further away, so if any number is close, then the nearest one
// at or above the wanted number is, or the nearest one below it.
function hasCloseNumber(sortedNumbers: Float64Array, wanted: number): boolean {
  let low = 0;
  let high = sortedNumbers.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if ((sortedNumbers[middle] ?? 0) < wanted) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  const atOrAbove = sortedNumbers[low];
  const below = sortedNumbers[low - 1];
  return (atOrAbove !== undefined && numbersClose(wanted, atOrAbove)) || (below !== undefined && numbersClose(wanted, below));
}

// A sentence or a piece of evidence, normalized, with its different words.
export interface ComparableText {
  normalized: string;
  // In order. The first and the last may be cut when the text is found inside another.
  wordList: string[];
  words: ReadonlySet<string>;
}

export function comparableText(text: string): ComparableText {
  const normalized = normalizeForMatching(text);
  const wordList = normalized === '' ? [] : normalized.split(' ');
  return { normalized, wordList, words: new Set(wordList) };
}

export function countSharedWords(sentence: ComparableText, evidence: ComparableText): number {
  let sharedWords = 0;
  for (const word of sentence.words) {
    if (evidence.words.has(word)) {
      sharedWords += 1;
    }
  }
  return sharedWords;
}

// Whether the sentence repeats the evidence: one contains the other, or at least 70% of the
// sentence's different words are in the evidence.
export function isNearVerbatim(sentence: ComparableText, evidence: ComparableText): boolean {
  if (sentence.normalized === '' || evidence.normalized === '') {
    return false;
  }
  const sentenceIsShorter = sentence.normalized.length <= evidence.normalized.length;
  const [shorter, longer] = sentenceIsShorter ? [sentence, evidence] : [evidence, sentence];
  if (innerWordsAreIn(shorter, longer) && containsText(longer.normalized, shorter.normalized)) {
    return true;
  }
  return sharesEnoughWords(sentence.words, evidence.words);
}

// A text can only be inside another when all its words but the first and the last are whole
// words there. Most pairs fail this at once, which saves the search through the letters.
function innerWordsAreIn(shorter: ComparableText, longer: ComparableText): boolean {
  for (let index = 1; index < shorter.wordList.length - 1; index += 1) {
    if (!longer.words.has(shorter.wordList[index] ?? '')) {
      return false;
    }
  }
  return true;
}

// Stops at the first missing word that puts the overlap out of reach. Most pairs share
// little, so this saves most of the work of a long plan.
function sharesEnoughWords(sentenceWords: ReadonlySet<string>, evidenceWords: ReadonlySet<string>): boolean {
  const wordCount = sentenceWords.size;
  let possibleSharedWords = wordCount;
  for (const word of sentenceWords) {
    if (!evidenceWords.has(word)) {
      possibleSharedWords -= 1;
      if (possibleSharedWords / wordCount < NEAR_VERBATIM_OVERLAP) {
        return false;
      }
    }
  }
  return true;
}
