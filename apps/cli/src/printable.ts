// Text that came from a deck (a skip reason, a zip entry name, an error
// detail) is untrusted. Written to a terminal as it is, an escape sequence in
// it could recolour or rewrite the screen, and a newline could start a line
// that looks like the command's own ("Skipped 0 shapes"). `printable` shows
// each such character as text instead, for example ESC as `\u{1b}`.

// The characters shown as text:
// - U+0000 to U+001F and U+007F: the C0 controls and DEL (ESC, newline, tab, ...).
// - U+0080 to U+009F: the C1 controls, which some terminals also act on.
// - U+2028 and U+2029: line and paragraph separators, which can look like a new line.
// - U+202A to U+202E and U+2066 to U+2069: bidirectional overrides and
//   isolates, which can make text display in a different order than it is.
const UNPRINTABLE_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

export function printable(text: string): string {
  return text.replace(UNPRINTABLE_CHARACTERS, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return `\\u{${codePoint.toString(16)}}`;
  });
}
