// The part of judging claims that needs no model: words. Words can show that a claim is missing
// or that something forbidden was said. They cannot show that a claim is right, so whatever they
// do not settle stays undecided and goes to a judge or a person.
import type { SourceCase } from '../source-cases/case-schema.ts';

export const CLAIM_WORDS_EVALUATOR = { name: 'claim_words', version: '1' } as const;

type RequiredClaim = SourceCase['claims']['required'][number];
type ProhibitedClaim = SourceCase['claims']['prohibited'][number];

export interface WordResult {
  claimId: string;
  outcome: 'not_met' | 'undecided';
  why: string;
}

export function checkRequiredWords(claim: RequiredClaim, narration: string): WordResult {
  const missing = claim.exact.find((waysToWrite) => !waysToWrite.some((words) => says(narration, words)));
  if (missing !== undefined) {
    return { claimId: claim.id, outcome: 'not_met', why: `never says ${missing.map((words) => `"${words}"`).join(' or ')}` };
  }
  const why = claim.exact.length === 0 ? 'the case lists no words to look for' : 'the words are there, which does not show that the claim is made correctly';
  return { claimId: claim.id, outcome: 'undecided', why };
}

export function checkProhibitedWords(claim: ProhibitedClaim, narration: string): WordResult {
  const said = claim.never_say.find((words) => says(narration, words));
  if (said !== undefined) {
    return { claimId: claim.id, outcome: 'not_met', why: `says "${said}"` };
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

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

// Whole words, whatever their case and spacing, so that "20%" is not found in "120%" and "1.2"
// not in "1.25" or "11.2".
export function says(text: string, words: string): boolean {
  const searched = simplified(text);
  const wanted = simplified(words);
  for (let start = searched.indexOf(wanted); start !== -1; start = searched.indexOf(wanted, start + 1)) {
    const end = start + wanted.length;
    const goesOnBefore = goesOn(wanted.charAt(0), searched.charAt(start - 1), searched.charAt(start - 2));
    const goesOnAfter = goesOn(wanted.at(-1) ?? '', searched.charAt(end), searched.charAt(end + 1));
    if (!goesOnBefore && !goesOnAfter) {
      return true;
    }
  }
  return false;
}

// Whether the word or number at the edge of the match continues beyond it.
function goesOn(edge: string, next: string, afterNext: string): boolean {
  if (!LETTER_OR_DIGIT.test(edge)) {
    return false;
  }
  const isInsideNumber = /[.,]/.test(next) && /\d/.test(edge) && /\d/.test(afterNext);
  return LETTER_OR_DIGIT.test(next) || isInsideNumber;
}

function simplified(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[‘’]/g, "'").replace(/[‐‑]/g, '-').replace(/\s+/g, ' ').trim();
}
