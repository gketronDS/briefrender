// Proposes a scene's new sentence with no model: the words that changed on the slide are
// changed in the narration too. It is only a proposal, which a person reads before it is used.
// Whenever it is not plain what to replace, there is no proposal, and the person writes the
// sentence: a wrong guess would put a false statement into the video.

export interface WordSwap {
  before: string;
  after: string;
}

// Punctuation at the edges of the changed words, such as the full stop after "Tuesday".
const LEADING_PUNCTUATION = /^[\s.,;:!?()"'“”‘’]+/u;
const TRAILING_PUNCTUATION = /[\s.,;:!?()"'“”‘’]+$/u;

function trimPunctuation(text: string): string {
  return text.replace(LEADING_PUNCTUATION, '').replace(TRAILING_PUNCTUATION, '');
}

// The words that differ between two versions of a text: everything between the words they share
// at the start and those they share at the end. Null when words were only added or only
// removed, because nothing then says where they belong in another sentence.
export function changedWords(textBefore: string, textAfter: string): WordSwap | null {
  const before = textBefore.split(/\s+/).filter((word) => word !== '');
  const after = textAfter.split(/\s+/).filter((word) => word !== '');
  const shorterLength = Math.min(before.length, after.length);

  let sharedAtStart = 0;
  while (sharedAtStart < shorterLength && before[sharedAtStart] === after[sharedAtStart]) {
    sharedAtStart += 1;
  }
  let sharedAtEnd = 0;
  while (sharedAtEnd < shorterLength - sharedAtStart && before.at(-1 - sharedAtEnd) === after.at(-1 - sharedAtEnd)) {
    sharedAtEnd += 1;
  }

  const wordsBefore = trimPunctuation(before.slice(sharedAtStart, before.length - sharedAtEnd).join(' '));
  const wordsAfter = trimPunctuation(after.slice(sharedAtStart, after.length - sharedAtEnd).join(' '));
  const isSwap = wordsBefore !== '' && wordsAfter !== '' && wordsBefore !== wordsAfter;
  return isSwap ? { before: wordsBefore, after: wordsAfter } : null;
}

// Every place where `words` stands in the text as whole words. "95" is not found in "1950", in
// "0.95" or in "95.5".
export function placesOf(words: string, text: string): number[] {
  const escaped = words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wholeWords = new RegExp(`(?<![\\p{L}\\p{N}_]|\\p{N}[.,])${escaped}(?![\\p{L}\\p{N}_]|[.,]\\p{N})`, 'gu');
  return [...text.matchAll(wholeWords)].map((match) => match.index);
}

// The narration with every swap made, or null when one of them has no single, clear place.
export function swapWords(narration: string, swaps: WordSwap[]): string | null {
  const afterByBefore = new Map<string, string>();
  for (const swap of swaps) {
    const known = afterByBefore.get(swap.before);
    if (known !== undefined && known !== swap.after) {
      return null;
    }
    afterByBefore.set(swap.before, swap.after);
  }

  // All places are found in the old text first, so that with 480 to 95 and 95 to 80 the new 95
  // is not swapped again.
  const edits: { start: number; end: number; after: string }[] = [];
  for (const [before, after] of afterByBefore) {
    const places = placesOf(before, narration);
    const start = places[0];
    if (start === undefined || places.length > 1) {
      return null;
    }
    edits.push({ start, end: start + before.length, after });
  }
  edits.sort((left, right) => left.start - right.start);

  let newText = '';
  let copiedUpTo = 0;
  for (const { start, end, after } of edits) {
    const overlapsLastEdit = start < copiedUpTo;
    if (overlapsLastEdit) {
      return null;
    }
    newText += narration.slice(copiedUpTo, start) + after;
    copiedUpTo = end;
  }
  return newText + narration.slice(copiedUpTo);
}
