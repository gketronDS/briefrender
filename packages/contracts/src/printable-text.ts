// Text that came from a file (an id, a path, narration) may hold terminal control codes or
// be very long. These helpers make it safe to print on one line.

// What JSON.stringify leaves as it is but a terminal may act on or a reader cannot see: DEL and
// the C1 controls, the Unicode line separators, every format character (\p{Cf}: zero-width
// characters, direction marks, tag characters, U+FEFF), and every other character that Unicode
// says to draw as nothing (variation selectors and fillers).
const UNSAFE_TO_PRINT = /[\u007f-\u009f\u2028\u2029\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

// One \uXXXX for each UTF-16 unit, as JSON writes a character: two for a tag character.
function unicodeEscape(character: string): string {
  const units = character.split('');
  return units.map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');
}

// JSON whose every unsafe character is written as \uXXXX. In JSON such characters can stand
// only inside strings, where the escape means the same character, so the value is unchanged.
export function printableJson(value: unknown, indent?: number): string {
  return JSON.stringify(value, null, indent).replace(UNSAFE_TO_PRINT, unicodeEscape);
}

// The first `maxLength` characters, with '…' when some were cut. The loop stops early, so a
// very long text costs no more than a short one.
export function clipped(text: string, maxLength: number): string {
  let kept = '';
  let keptCount = 0;
  for (const character of text) {
    if (keptCount === maxLength) {
      return `${kept}…`;
    }
    kept += character;
    keptCount += 1;
  }
  return kept;
}

const MAX_QUOTED_LENGTH = 80;

// Text from a file as part of a message: quoted, escaped and cut to 80 characters.
export function quoted(text: string): string {
  return printableJson(clipped(text, MAX_QUOTED_LENGTH));
}

// Text from a file inside a message, escaped and cut like `quoted` but without the quotes.
export function printableLine(text: string): string {
  return quoted(text).slice(1, -1);
}
