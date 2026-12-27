// Takes out of a Markdown file what nobody sees who reads it: comments, and scripts and styles
// written as HTML. Code blocks and `code` in a sentence keep theirs, because there it is shown.
const FENCE_LINE = /^[\s>]*(`{3,}(?=[^`]*$)|~{3,})/;
const HIDDEN_START = /<!--|<(script|style)\b/gi;

export function withoutHiddenText(lines: readonly string[]): string[] {
  const kept: string[] = [];
  const lastLineWith = lastLines(lines);
  // The marks that opened a block of code.
  let fence: string | null = null;
  // What ends the hidden text that is still open.
  let hiddenUntil: string | null = null;
  for (const [index, line] of lines.entries()) {
    const marks: string | undefined = hiddenUntil === null ? FENCE_LINE.exec(line)?.[1] : undefined;
    if (fence !== null || marks !== undefined) {
      const closes: boolean = fence !== null && marks?.startsWith(fence) === true;
      fence = closes ? null : (fence ?? marks ?? null);
      kept.push(line);
      continue;
    }
    const cut = withoutHiddenIn(line, hiddenUntil, (end) => (lastLineWith.get(end) ?? -1) > index);
    hiddenUntil = cut.hiddenUntil;
    kept.push(cut.shown);
  }
  return kept;
}

const ENDS = ['-->', '</script', '</style'] as const;

// The number of the last line that holds each ending, to know whether a hidden text ends at all.
function lastLines(lines: readonly string[]): Map<string, number> {
  return new Map(ENDS.map((end) => [end, lines.findLastIndex((line) => line.toLowerCase().includes(end))]));
}

function withoutHiddenIn(line: string, openUntil: string | null, endsLater: (end: string) => boolean): { shown: string; hiddenUntil: string | null } {
  const lowered = line.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
  let shown = '';
  let position = 0;
  let hiddenUntil = openUntil;
  const isInCode = codeCheck(line);
  while (true) {
    if (hiddenUntil !== null) {
      const end = lowered.indexOf(hiddenUntil, position);
      if (end === -1) {
        return { shown, hiddenUntil };
      }
      position = hiddenUntil === '-->' ? end + 3 : endOfTag(line, end);
      hiddenUntil = null;
    }
    HIDDEN_START.lastIndex = position;
    let start = HIDDEN_START.exec(line);
    while (start !== null && isInCode(start.index)) {
      start = HIDDEN_START.exec(line);
    }
    if (start === null) {
      return { shown: shown + line.slice(position), hiddenUntil: null };
    }
    const until = start[1] === undefined ? '-->' : `</${start[1].toLowerCase()}`;
    const startsLine = line.slice(0, start.index).trim() === '';
    const ends = lowered.includes(until, start.index) || endsLater(until);
    if (!ends && !startsLine) {
      // Such as 'a <!-- that nobody closed', which is shown as it was typed.
      return { shown: shown + line.slice(position), hiddenUntil: null };
    }
    shown += line.slice(position, start.index);
    position = start.index + start[0].length;
    hiddenUntil = until;
  }
}

function endOfTag(line: string, from: number): number {
  const end = line.indexOf('>', from);
  return end === -1 ? line.length : end + 1;
}

// Whether a place in the line stands between two `. It is asked from left to right, so it counts
// on from the last place; counting from the start each time would take too long in a hostile line.
function codeCheck(line: string): (position: number) => boolean {
  const lastSign = line.lastIndexOf('`');
  let counted = 0;
  let isOpen = false;
  return (position) => {
    for (; counted < position; counted += 1) {
      isOpen = line.charAt(counted) === '`' ? !isOpen : isOpen;
    }
    return isOpen && lastSign > position;
  };
}
