// Shows text that came from outside without letting it act on the terminal or mislead a
// reader: control characters can move the cursor or change colours, and bidirectional ones
// can make text read in another order than it is written.

const MAX_SHOWN_LENGTH = 100;

// What JSON.stringify leaves as it is: DEL and the C1 controls, the bidirectional marks,
// embeddings and isolates, zero-width characters, the line separators and the byte order mark.
const INVISIBLE_CHARACTERS = /[\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;

// Writes each of those as \uXXXX. In JSON text this changes nothing for a JSON reader, as
// such a character can only stand inside a string there.
export function escapeInvisible(text: string): string {
  return text.replace(INVISIBLE_CHARACTERS, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

// One line, in quotes, cut to a readable length. JSON.stringify escapes the quotes, the line
// breaks and the other C0 controls.
export function printable(text: string): string {
  const shown = text.slice(0, MAX_SHOWN_LENGTH);
  const cutMark = shown.length < text.length ? '… (cut)' : '';
  return `${escapeInvisible(JSON.stringify(shown))}${cutMark}`;
}
