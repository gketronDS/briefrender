// Text that came from a file (an id, a path, narration) may hold terminal control codes or
// be very long. These helpers make it safe to print on one line.

// What JSON.stringify leaves as it is but a terminal may act on: DEL and the C1 controls,
// the Unicode line separators, the marks that reverse the reading direction, and U+FEFF.
const UNSAFE_IN_TERMINAL = /[\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g;

function unicodeEscape(character: string): string {
  return `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`;
}

// JSON whose every unsafe character is written as \uXXXX. In JSON such characters can stand
// only inside strings, where the escape means the same character, so the value is unchanged.
export function printableJson(value: unknown, indent?: number): string {
  return JSON.stringify(value, null, indent).replace(UNSAFE_IN_TERMINAL, unicodeEscape);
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
