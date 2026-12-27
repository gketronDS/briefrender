// Takes out of a Markdown file what nobody sees who reads its page: comments and the lines that
// only define links. Those words are not the project's explanation, and somebody could hide orders
// for a program in them. Every line stays in its place, so line numbers do not change. Code is
// left alone, also `a comment in code`. When in doubt it hides, because a passage too few does
// less harm than a hidden order.

const COMMENT_ENDS: Readonly<Record<string, string>> = { '<!--': '-->', '{/*': '*/}' };
const COMMENT_START = /<!--|\{\/\*/g;
// '[docs]: https://example.com', also used as '[//]: # (a comment)'. A footnote, '[^1]:', is shown.
const LINK_DEFINITION = /^[ \t]*\[(?!\^)[^\]]+\]:/;
const FENCE = /^[ \t]*(`{3,}|~{3,})(.*)$/;
// What can stand before a fence on its line: list marks and quote marks.
const MARKS_BEFORE = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+|>[ \t]*)+/;

// The backticks or tildes that open a code block on this line, or null. '```npm test```' on one
// line is a piece of a sentence and opens nothing.
export function openingFence(line: string): string | null {
  const [, mark = '', rest = ''] = FENCE.exec(line) ?? [];
  const isInOneLine = mark.startsWith('`') && rest.includes('`');
  return mark === '' || isInOneLine ? null : mark;
}

export function closesFence(line: string, mark: string): boolean {
  const closing = line.trim();
  return closing.length >= mark.length && closing === (mark[0] ?? '`').repeat(closing.length);
}

// The line after the code block that opens at `start`, or null when none opens there. Code inside
// a list or a quote ends with the list or quote, even when nobody closed it.
function endOfCode(lines: string[], start: number): number | null {
  const line = lines[start] ?? '';
  const withoutMarks = line.replace(MARKS_BEFORE, '');
  const mark = openingFence(withoutMarks);
  if (mark === null) {
    return null;
  }
  const isInside = withoutMarks !== line || /^[ \t]/.test(line);
  for (let index = start + 1; index < lines.length; index += 1) {
    const next = lines[index] ?? '';
    if (closesFence(next.replace(/^[ \t>]+/, ''), mark)) {
      return index + 1;
    }
    if (isInside && next.trim() !== '' && !/^[ \t>]/.test(next)) {
      return index;
    }
  }
  return lines.length;
}

// Where each piece of `code` in a line begins and ends: from a run of backticks to the next run
// that is as long.
function codeSpans(line: string): Map<number, number> {
  const spans = new Map<number, number>();
  const nextByLength = new Map<number, number>();
  const runs = [...line.matchAll(/`+/g)];
  for (const run of runs.reverse()) {
    const length = run[0].length;
    const next = nextByLength.get(length);
    if (next !== undefined) {
      spans.set(run.index, next + length);
    }
    nextByLength.set(length, run.index);
  }
  return spans;
}

// Where the next comment of a line starts, not counting marks inside code.
function findCommentStart(line: string, from: number, spans: Map<number, number>): { index: number; mark: string } | null {
  const next = /`+|<!--|\{\/\*/g;
  next.lastIndex = from;
  for (let found = next.exec(line); found !== null; found = next.exec(line)) {
    if (!found[0].startsWith('`')) {
      return { index: found.index, mark: found[0] };
    }
    next.lastIndex = spans.get(found.index) ?? next.lastIndex;
  }
  return null;
}

export interface VisibleLines {
  lines: string[];
  // True when a comment is never closed, so that everything after it is hidden.
  endsInComment: boolean;
}

export function hideInvisible(lines: string[]): VisibleLines {
  const visible = [...lines];
  // The mark that ends the comment we are in; null outside comments.
  let commentEnd: string | null = null;
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? '';
    const endOfBlock = commentEnd === null ? endOfCode(lines, index) : null;
    if (endOfBlock !== null) {
      index = endOfBlock;
      continue;
    }
    if (commentEnd === null && LINK_DEFINITION.test(line)) {
      visible[index] = '';
      index += 1;
      continue;
    }
    const spans = line.search(COMMENT_START) === -1 ? new Map<number, number>() : codeSpans(line);
    let kept = '';
    let position = 0;
    while (position < line.length) {
      if (commentEnd !== null) {
        const end = line.indexOf(commentEnd, position);
        position = end === -1 ? line.length : end + commentEnd.length;
        commentEnd = end === -1 ? commentEnd : null;
        continue;
      }
      const start = findCommentStart(line, position, spans);
      kept += line.slice(position, start?.index ?? line.length);
      position = start === null ? line.length : start.index + start.mark.length;
      if (start !== null) {
        // '<!-->' and '<!--->' are whole comments.
        const closedAtOnce = start.mark === '<!--' ? /^-?>/.exec(line.slice(position, position + 2)) : null;
        position += closedAtOnce?.[0].length ?? 0;
        commentEnd = closedAtOnce === null ? (COMMENT_ENDS[start.mark] ?? null) : null;
      }
    }
    visible[index] = kept;
    index += 1;
  }
  return { lines: visible, endsInComment: commentEnd !== null };
}
