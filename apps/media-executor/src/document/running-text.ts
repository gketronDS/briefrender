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
export function shiftedText(textBefore: string, shift: Shift, typed: string): string {
  // Markdown can have marks between them, as in '**$20 billion**<sup>3</sup>'.
  const before = textBefore.replace(/[*_]{1,3}$/, '');
  const text = typed.trim();
  if (shift === 'lowered') {
    // H₂O reads well as 'H2O', but a digit after a digit would make another number.
    return /\d$/.test(before) && /^\d/.test(text) ? `_${text}` : typed;
  }
  if (AMOUNT.test(before.trimEnd()) && /^\d/.test(text)) {
    return ` [${text}]`;
  }
  if (isFootnoteMark(before, text)) {
    // '$20 billion³' is a mark and '3 beta²' may be a power, so there it is kept, but apart.
    return COUNTED_WORD.test(before) && /^\d/.test(text) && !isAfterYear(before) ? ` [${text}]` : '';
  }
  const isOrdinal = /(?:\d|\bn)$/.test(before) && /^(?:st|nd|rd|th|er|re|ère|ème)$/i.test(text);
  // '1st' and 'Brand™' read well as they are.
  if (text === '' || isOrdinal || /^(?:[™®©℠]|TM|SM)$/.test(text)) {
    return typed;
  }
  // A small label such as 'new' is a word of its own, but the 'n' of '2ⁿ' is a power.
  return /^\p{L}{3,}/u.test(text) ? ` ${text}` : `^${text}`;
}

// Behind these a small raised number belongs to the unit: '40 feet²', '9.8 metres per second²'.
const LONG_UNIT = /(?<!\p{L})(?:feet|foot|inch|inches|yards?|miles?|pixels?|(?:kilo|centi|milli)?met(?:er|re)s?)$/iu;
const UNIT_OF_TIME = /(?:\d\s?|\bper\s|\/)(?:seconds?|minutes?|hours?)$/i;
// '$20', '$1.2M' or '€5 bn': a raised number behind an amount is never a power.
const AMOUNT = /[$€£¥]\s?\d[\d.,]*\s?\p{L}*$/u;
// 'billion' in '$20 billion'. The first group is the number.
const COUNTED_WORD = /(?:^|\s)(\S*\d\S*)\s?\p{L}+$/u;
const YEAR_OR_QUARTER = /^\(?(?:(?:FY\s?)?(?:19|20)\d\d|FY\d\d|[QH][1-4])$/i;

function isAfterYear(before: string): boolean {
  return YEAR_OR_QUARTER.test(COUNTED_WORD.exec(before)?.[1] ?? '');
}

// '[3]', '*' or a small number behind a word or a full stop: 'revenue¹', 'last year.²'. Behind a
// number, a short word, a symbol or a unit it is a power: '10⁶', 'm²', 'x²', '9 seconds²'.
function isFootnoteMark(before: string, text: string): boolean {
  if (/^(?:\[[^\]]{1,10}\]|[*†‡]{1,3})$/.test(text)) {
    return true;
  }
  const isSmallNumber = /^\d{1,3}(?:\s?[,–-]\s?\d{1,3})*$/.test(text);
  const followsWord = /\p{L}{4}$/u.test(before) && !LONG_UNIT.test(before) && !UNIT_OF_TIME.test(before);
  return isSmallNumber && (followsWord || /[.,;:!?"”’»]$/u.test(before.trimEnd()));
}
