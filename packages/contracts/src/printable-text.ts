// Text that came from a file may hold terminal control codes, characters nobody can see, or a
// megabyte. Every command prints such text through these helpers and no others; they share one
// list of characters. This package is the lowest layer, so any code may import them.

// What JSON.stringify leaves as it is but a terminal may act on or a reader cannot see: DEL and
// the C1 controls, the Unicode line separators, halves of a character pair, every format
// character (\p{Cf}: direction marks, zero-width characters, the soft hyphen, tag characters,
// U+FEFF), code points that are no character, and every other character that Unicode says to
// draw as nothing (variation selectors and the Hangul fillers).
const UNSAFE_IN_JSON = '\\u007f-\\u009f\\u2028\\u2029\\p{Cf}\\p{Cs}\\p{Noncharacter_Code_Point}\\p{Default_Ignorable_Code_Point}';
const UNSAFE_IN_JSON_PATTERN = new RegExp(`[${UNSAFE_IN_JSON}]`, 'gu');
// In plain text the C0 controls, line breaks and tabs included, are still there too.
const UNSAFE_PATTERN = new RegExp(`[\\u0000-\\u001f${UNSAFE_IN_JSON}]`, 'gu');

// One \uXXXX for each UTF-16 unit, as JSON writes a character: two for a tag character.
function unicodeEscape(character: string): string {
  const units = character.split('');
  return units.map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');
}

// Longer than any sentence the commands write themselves.
const MAX_SENTENCE_LENGTH = 1_000;

// A whole sentence that may already hold text from a file or from another program, on one line.
// Its quotes stay as they are. Where you write the sentence yourself, use `quoted` or
// `printableLine` on the text inside it instead.
export function printableSentence(sentence: string): string {
  return clipped(sentence, MAX_SENTENCE_LENGTH).replace(UNSAFE_PATTERN, unicodeEscape);
}

// JSON whose every unsafe character is written as \uXXXX. In JSON such characters can stand
// only inside strings, where the escape means the same character, so the value is unchanged.
export function printableJson(value: unknown, indent?: number): string {
  return JSON.stringify(value, null, indent).replace(UNSAFE_IN_JSON_PATTERN, unicodeEscape);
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
// For text worth more room: a path, a claim, a library's message.
export const LONG_TEXT = { maxLength: 300 };

// Text from a file as part of a message: quoted, escaped and cut, to 80 characters by default.
// (The limit is an object so that `ids.map(quoted)` cannot pass a list position as the limit.)
export function quoted(text: string, options: { maxLength: number } = { maxLength: MAX_QUOTED_LENGTH }): string {
  return printableJson(clipped(text, options.maxLength));
}

// Text from a file inside a message, escaped and cut like `quoted` but without the quotes.
export function printableLine(text: string, options?: { maxLength: number }): string {
  return quoted(text, options).slice(1, -1);
}

const DRAWS_ALONE = /^[^\p{C}\p{M}\p{Z}\p{Default_Ignorable_Code_Point}]$/u;

// 'U+4E2D 中', or the number alone for a character that shows nothing by itself.
export function describeCharacter(character: string): string {
  const name = codePointName(character);
  return DRAWS_ALONE.test(character) ? `${name} ${character}` : name;
}

export function codePointName(character: string): string {
  const codePoint = character.codePointAt(0) as number;
  return `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`;
}
