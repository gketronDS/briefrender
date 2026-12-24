// Characters that must never reach a terminal as they are, for the tests of printable-text.ts
// and of every command that prints text from a file.
export const UNSAFE_CHARACTERS: readonly (readonly [name: string, character: string])[] = [
  ['escape', '\u001b'],
  ['line break', '\n'],
  ['carriage return', '\r'],
  ['backspace', '\b'],
  ['delete', '\u007f'],
  ['C1 control sequence introducer', '\u009b'],
  ['next line', '\u0085'],
  ['soft hyphen', '\u00ad'],
  ['Arabic letter mark', '\u061c'],
  ['Mongolian vowel separator', '\u180e'],
  ['zero-width space', '\u200b'],
  ['zero-width joiner', '\u200d'],
  ['right-to-left mark', '\u200f'],
  ['right-to-left override', '\u202e'],
  ['right-to-left isolate', '\u2067'],
  ['word joiner', '\u2060'],
  ['line separator', '\u2028'],
  ['paragraph separator', '\u2029'],
  ['byte-order mark', '\ufeff'],
  ['variation selector', '\ufe0f'],
  ['Hangul choseong filler', '\u115f'],
  ['Hangul jungseong filler', '\u1160'],
  ['Hangul filler', '\u3164'],
  ['half-width Hangul filler', '\uffa0'],
  ['tag letter', '\u{e0041}'],
  ['half of a character pair', '\ud800'],
  ['no character', '\uffff'],
];

// All of them, for one refusal.
export const UNSAFE_TEXT = UNSAFE_CHARACTERS.map(([, character]) => character).join('');

// Fails with the name of the first one found. `printed` is a command's output, where a line break
// at the end of a line is the command's own.
export function findUnsafeCharacter(printed: string): string | null {
  const found = UNSAFE_CHARACTERS.find(([name, character]) => name !== 'line break' && printed.includes(character));
  return found?.[0] ?? null;
}
