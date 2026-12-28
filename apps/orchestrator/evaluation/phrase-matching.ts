// How the evaluation looks for a phrase in a narration: letter case, the kind of white space and
// the kind of apostrophe do not matter, and neither does how an accent is stored. Everything
// else must be the same, so another word order or a synonym is not found.

const APOSTROPHES = /[\u2018\u2019\u201b\u02bc\u2032\u00b4`]/g;
const WHITE_SPACE_RUN = /\s+/g;

function normalized(text: string): string {
  return text.normalize('NFC').toLowerCase().replace(APOSTROPHES, "'").replace(WHITE_SPACE_RUN, ' ').trim();
}

const WORD_CHARACTER = /[\p{L}\p{N}\p{M}_]/u;
const DIGIT = /\p{N}/u;

// Whether a word or a number continues across `index`. A point or comma between two digits
// belongs to the number, so '5' is not found in '3.5' and '200' is not found in '1,200'.
function isInsideWord(text: string, index: number): boolean {
  const before = text.charAt(index - 1);
  const after = text.charAt(index);
  if (WORD_CHARACTER.test(before) && WORD_CHARACTER.test(after)) {
    return true;
  }
  const isAfterSeparator = /[.,]/.test(before) && DIGIT.test(after) && DIGIT.test(text.charAt(index - 2));
  const isBeforeSeparator = /[.,]/.test(after) && DIGIT.test(before) && DIGIT.test(text.charAt(index + 1));
  return isAfterSeparator || isBeforeSeparator;
}

export function containsPhrase(text: string, phrase: string): boolean {
  const searched = normalized(text);
  const wanted = normalized(phrase);
  if (wanted === '') {
    return false;
  }
  let start = searched.indexOf(wanted);
  while (start !== -1) {
    const end = start + wanted.length;
    if (!isInsideWord(searched, start) && !isInsideWord(searched, end)) {
      return true;
    }
    start = searched.indexOf(wanted, start + 1);
  }
  return false;
}
