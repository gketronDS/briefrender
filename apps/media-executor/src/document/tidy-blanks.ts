// Every run of blanks as one space, and none at the ends. Only a blank that groups the digits of a
// number stays another one: '1\u202f250' is one number, where '1 250' could be two.
const GROUPING_BLANK = /^[\u00a0\u202f\u2009]$/;

export function tidyBlanks(text: string): string {
  const tidied = text.replace(/\s+/g, (blanks, position: number) => {
    const isBetweenDigits = isDigit(text.charAt(position - 1)) && isDigit(text.charAt(position + blanks.length));
    if (!isBetweenDigits || !GROUPING_BLANK.test(blanks)) {
      return ' ';
    }
    // The thin space means the same as the narrow one that does not break, which readers know.
    return blanks === '\u2009' ? '\u202f' : blanks;
  });
  return tidied.trim();
}

function isDigit(character: string): boolean {
  return character >= '0' && character <= '9';
}
