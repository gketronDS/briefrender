// Takes out of the lines of a Markdown file what nobody sees who reads it: comments, and scripts
// and styles written as HTML. The reader gives it every line that is not code; what stands between
// ` signs in a sentence is shown, so it stays.
const HIDDEN_START = /<!--|<(script|style)\b/gi;
const ENDS = ['-->', '</script', '</style'];

export class HiddenText {
  // For each ending, the number of the last line that holds it: whether a hidden text ends at all.
  readonly #lastLineWith: ReadonlyMap<string, number>;
  // What ends the hidden text that is still open.
  #openUntil: string | null = null;

  constructor(lines: readonly string[]) {
    this.#lastLineWith = new Map(ENDS.map((end) => [end, lines.findLastIndex((line) => line.toLowerCase().includes(end))]));
  }

  get isOpen(): boolean {
    return this.#openUntil !== null;
  }

  shownOf(line: string, index: number): string {
    // Only A to Z are changed, so every place in it is the same place in `line`.
    const lowered = line.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
    const firstWord = line.search(/\S/);
    const isInCode = codeCheck(line);
    let shown = '';
    let position = 0;
    while (true) {
      if (this.#openUntil !== null) {
        const end = lowered.indexOf(this.#openUntil, position);
        if (end === -1) {
          return shown;
        }
        position = this.#openUntil === '-->' ? end + 3 : endOfTag(line, end);
        this.#openUntil = null;
      }
      HIDDEN_START.lastIndex = position;
      let start = HIDDEN_START.exec(line);
      while (start !== null && isInCode(start.index)) {
        start = HIDDEN_START.exec(line);
      }
      if (start === null) {
        return shown + line.slice(position);
      }
      const until = start[1] === undefined ? '-->' : `</${start[1].toLowerCase()}`;
      const ends = lowered.includes(until, start.index) || (this.#lastLineWith.get(until) ?? -1) > index;
      if (!ends && start.index > firstWord) {
        // Such as 'a <!-- that nobody closed', which is shown as it was typed.
        return shown + line.slice(position);
      }
      shown += line.slice(position, start.index);
      position = start.index + start[0].length;
      this.#openUntil = until;
    }
  }
}

function endOfTag(line: string, from: number): number {
  const end = line.indexOf('>', from);
  return end === -1 ? line.length : end + 1;
}

// Whether a place in the line is code. As many ` signs as open code close it, so that
// '``a ` b``' is one piece. The places must be asked from left to right.
function codeCheck(line: string): (position: number) => boolean {
  const spans = codeSpans(line);
  let next = 0;
  return (position) => {
    while ((spans[next]?.end ?? Infinity) <= position) {
      next += 1;
    }
    return (spans[next]?.start ?? Infinity) <= position;
  };
}

function codeSpans(line: string): { start: number; end: number }[] {
  const marks = [...line.matchAll(/`+/g)].map((match) => ({ start: match.index, length: match[0].length }));
  const lastOfLength = new Map(marks.map((mark, index) => [mark.length, index]));
  const spans: { start: number; end: number }[] = [];
  for (let index = 0; index < marks.length; index += 1) {
    const opening = marks[index];
    if (opening === undefined || (lastOfLength.get(opening.length) ?? index) === index) {
      continue;
    }
    index += 1;
    while (marks[index]?.length !== opening.length) {
      index += 1;
    }
    spans.push({ start: opening.start, end: (marks[index]?.start ?? line.length) + opening.length });
  }
  return spans;
}
