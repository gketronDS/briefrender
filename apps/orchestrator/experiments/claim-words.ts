// The part of judging claims that needs no model: words. Words can show that a claim is missing
// or that something forbidden was said. They cannot show that a claim is right, so whatever they
// do not settle stays undecided and goes to a judge or a person.
import type { SourceCase } from '../source-cases/case-schema.ts';

export const CLAIM_WORDS_EVALUATOR = { name: 'claim_words', version: '1' } as const;

// A run record takes no longer ones.
export const LONGEST_REASON = 900;

type RequiredClaim = SourceCase['claims']['required'][number];
type ProhibitedClaim = SourceCase['claims']['prohibited'][number];

export interface WordResult {
  claimId: string;
  outcome: 'not_met' | 'undecided';
  why: string;
}

export function checkRequiredWords(claim: Pick<RequiredClaim, 'id' | 'exact'>, narration: string): WordResult {
  const missing = claim.exact.find((waysToWrite) => !waysToWrite.some((words) => says(narration, words)));
  if (missing !== undefined) {
    return { claimId: claim.id, outcome: 'not_met', why: `never says ${missing.map((words) => `"${words}"`).join(' or ')}`.slice(0, LONGEST_REASON) };
  }
  const why = claim.exact.length === 0 ? 'the case lists no words to look for' : 'the words are there, which does not show that the claim is made correctly';
  return { claimId: claim.id, outcome: 'undecided', why };
}

export function checkProhibitedWords(claim: Pick<ProhibitedClaim, 'id' | 'never_say'>, narration: string): WordResult {
  const said = claim.never_say.find((words) => says(narration, words));
  if (said !== undefined) {
    return { claimId: claim.id, outcome: 'not_met', why: `says "${said}"`.slice(0, LONGEST_REASON) };
  }
  return { claimId: claim.id, outcome: 'undecided', why: 'none of the forbidden words is there, but the same can be said in other words' };
}

export interface WordsToRead {
  id: string;
  words: string;
  sentence: string;
}

// Sentences with words that are right in one place and wrong in another. Never a pass or a failure.
export function wordsToRead(sourceCase: SourceCase, narration: string): WordsToRead[] {
  const sentences = narration.split(/(?<=[.!?])\s+/).filter((sentence) => sentence !== '');
  return sourceCase.claims.ambiguous_words.flatMap(({ id, words }) =>
    sentences.flatMap((sentence) => {
      const found = words.find((item) => says(sentence, item));
      return found === undefined ? [] : [{ id, words: found, sentence }];
    }),
  );
}

const LETTER_OR_DIGIT = /[\p{L}\p{N}_]/u;

// Whole words, whatever their case and spacing, so that "20%" is not found in "120%" and "1.2"
// not in "1.25" or "11.2".
export function says(text: string, words: string): boolean {
  const searched = simplified(text);
  const wanted = simplified(words);
  if (wanted === '') {
    return false;
  }
  for (let start = searched.indexOf(wanted); start !== -1; start = searched.indexOf(wanted, start + 1)) {
    const end = start + wanted.length;
    const goesOnBefore = goesOn(wanted.charAt(0), searched.charAt(start - 1), searched.charAt(start - 2), 'before');
    const goesOnAfter = goesOn(wanted.at(-1) ?? '', searched.charAt(end), searched.charAt(end + 1), 'after');
    const isDenied = searched.slice(0, start).endsWith('non-');
    if (!goesOnBefore && !goesOnAfter && !isDenied) {
      return true;
    }
  }
  return false;
}

// Whether the word or number at the edge of the match continues beyond it. `next` is the character
// beside the match and `afterNext` the one beyond that.
function goesOn(edge: string, next: string, afterNext: string, side: 'before' | 'after'): boolean {
  if (!LETTER_OR_DIGIT.test(edge)) {
    // "ASP.NET" does not say ".NET", and "10-5%" does not say "-5%".
    return side === 'before' && /[.-]/.test(edge) && LETTER_OR_DIGIT.test(next);
  }
  if (side === 'after' && (`${next}${afterNext}` === "'t" || `${next}${afterNext}` === '++' || next === '#')) {
    // "can't" is not "can", and "C++" and "C#" are not "C".
    return true;
  }
  const isNumber = /\d/.test(edge);
  if (isNumber && side === 'before') {
    // "v1.2" says 1.2, and "-5" does not say 5; the "20" in "10-20" is a number of its own.
    if (next === 'v' && !LETTER_OR_DIGIT.test(afterNext)) {
      return false;
    }
    if (next === '-' && !LETTER_OR_DIGIT.test(afterNext)) {
      return true;
    }
  }
  const isInsideNumber = isNumber && /[.,]/.test(next) && /\d/.test(afterNext);
  return LETTER_OR_DIGIT.test(next) || isInsideNumber;
}

// One spelling for what sounds the same: dashes, apostrophes, spaces, "20 percent" for
// "20%" and "3120" for "3,120".
// Characters that nobody sees or hears are dropped.
function simplified(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[‐‑‒–−]/g, '-')
    .replace(/(?<=\d),(?=\d{3}(?!\d))/g, '')
    .replace(/(\d)[\s-]*(?:%|percent\b|per cent\b)/g, '$1%')
    .replace(/\s+/g, ' ')
    .trim();
}
