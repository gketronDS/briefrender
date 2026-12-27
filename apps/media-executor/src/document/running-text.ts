// The words of one paragraph while a reader collects them. It takes care of raised and lowered
// signs: '10' followed by a raised '6' means a million, and must never become the number 106.

// Enough of the text's end to judge what a raised sign belongs to. Looking at the whole text each
// time would take too long in a paragraph with a hundred thousand raised signs.
const END_LENGTH = 60;

export type Shift = 'raised' | 'lowered';

export class RunningText {
  #text = '';
  #end = '';
  // Neighbours are collected first: Word can hold a raised '10' as '1' and '0'.
  #shifted: { shift: Shift; text: string } | null = null;

  add(text: string): void {
    if (text !== '') {
      this.#settleShifted();
      this.#append(text);
    }
  }

  addShifted(shift: Shift, text: string): void {
    if (this.#shifted?.shift !== shift) {
      this.#settleShifted();
      this.#shifted = { shift, text: '' };
    }
    this.#shifted.text += text;
  }

  // Gives the text and starts again with none.
  take(): string {
    this.#settleShifted();
    const text = this.#text;
    this.#text = '';
    this.#end = '';
    return text;
  }

  get isAtLineStart(): boolean {
    return this.#shifted === null && (this.#end === '' || this.#end.endsWith('\n'));
  }

  #append(text: string): void {
    this.#text += text;
    this.#end = (this.#end + text.slice(-END_LENGTH)).slice(-END_LENGTH);
  }

  #settleShifted(): void {
    const shifted = this.#shifted;
    this.#shifted = null;
    if (shifted !== null) {
      this.#append(shiftedText(this.#end, shifted.shift, shifted.text));
    }
  }
}

// How a raised or lowered text is written on the line, after a text that ends with `before`.
export function shiftedText(before: string, shift: Shift, typed: string): string {
  const text = typed.trim();
  if (shift === 'lowered') {
    // H₂O reads well as 'H2O', but a digit after a digit would make another number.
    return /\d$/.test(before) && /^\d/.test(text) ? `_${text}` : typed;
  }
  if (isFootnoteMark(before, text)) {
    return '';
  }
  const isOrdinal = /\d$/.test(before) && /^(?:st|nd|rd|th|er|re|ère|ème)$/i.test(text);
  // '1st' and 'Brand™' read well as they are.
  if (text === '' || isOrdinal || /^(?:[™®©℠]|TM|SM)$/.test(text)) {
    return typed;
  }
  // A small label such as 'new' is a word of its own, but the 'n' of '2ⁿ' is a power.
  return /^\p{L}{3,}/u.test(text) ? ` ${text}` : `^${text}`;
}

// Behind these a small raised number belongs to the unit: '40 feet²'.
const LONG_UNIT = /(?:feet|foot|inch|inches|yards?|miles?|met(?:er|re)s?)$/i;

// '[3]', '*' or a small number behind a word or a full stop: 'revenue¹', 'last year.²'. Behind a
// number, a short word or a symbol, or behind a unit, it is a power: '10⁶',
// 'm²', 'x²', '40 feet²'.
function isFootnoteMark(before: string, text: string): boolean {
  if (/^(?:\[[^\]]{1,10}\]|[*†‡]{1,3})$/.test(text)) {
    return true;
  }
  const isSmallNumber = /^\d{1,3}(?:\s?[,–-]\s?\d{1,3})*$/.test(text);
  const followsWord = /\p{L}{4}$/u.test(before) && !LONG_UNIT.test(before);
  return isSmallNumber && (followsWord || /[.,;:!?"”’»]$/u.test(before.trimEnd()));
}
