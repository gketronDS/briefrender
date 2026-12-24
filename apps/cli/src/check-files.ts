const MAX_SHOWN_CHARACTERS = 300;
// Line breaks, control characters, the invisible marks that reorder or hide text, and halves
// of a character pair.
const INVISIBLE_CHARACTER = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;

// Text from an input file made safe to print on one line of a terminal: cut to a readable
// length, with every invisible character written as an escape.
export function safeText(text: string): string {
  const isCut = text.length > MAX_SHOWN_CHARACTERS;
  const shown = isCut ? `${text.slice(0, MAX_SHOWN_CHARACTERS)}...` : text;
  return shown.replace(INVISIBLE_CHARACTER, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return `\\u{${codePoint.toString(16)}}`;
  });
}
