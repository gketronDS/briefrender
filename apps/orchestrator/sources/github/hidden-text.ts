// Takes out of a Markdown file what nobody sees who reads its page: comments and the lines that
// only define links. Those words are not the project's explanation, and somebody could hide orders
// for a program in them. Every line stays in its place, so line numbers do not change.
//
// The rule is simple and strict on purpose. Finding out what is code in every corner of Markdown
// takes a whole Markdown program, and a mistake there would show a hidden order. So a comment is
// kept only in the plainest kind of code block; losing one from other code does little harm.

// '[docs]: https://example.com', also used as '[//]: # (a comment)'. A footnote, '[^1]:', is shown.
const LINK_DEFINITION = /^\[(?!\^)(?:[^\]\\]|\\.)+\]:[ \t]*\S+(?:[ \t]+(?:".*"|'.*'|\(.*\)))?[ \t]*$/;
// List marks and quote marks.
const MARKS_BEFORE = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+|>[ \t]*)*/;
const FENCE = /^[ \t]*(`{3,}|~{3,})(.*)$/;
const HTML_TAG = /^[ \t]*<\/?[a-zA-Z]/;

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

// The line after the plain code block that opens at `start`, or null when none does: its first
// line is not indented, and its last is indented by three spaces at most.
function endOfPlainCode(lines: string[], start: number): number | null {
  const line = lines[start] ?? '';
  const mark = /^[`~]/.test(line) ? openingFence(line) : null;
  if (mark === null) {
    return null;
  }
  for (let index = start + 1; index < lines.length; index += 1) {
    const next = lines[index] ?? '';
    if (/^ {0,3}[`~]/.test(next) && closesFence(next, mark)) {
      return index + 1;
    }
  }
  return lines.length;
}

interface HiddenLine {
  kept: string;
  isInComment: boolean;
}

function hideInLine(line: string, startsInComment: boolean): HiddenLine {
  let isInComment = startsInComment;
  let kept = '';
  let position = 0;
  while (position < line.length) {
    const mark = isInComment ? '-->' : '<!--';
    const found = line.indexOf(mark, position);
    const end = found === -1 ? line.length : found;
    const next = found === -1 ? line.length : found + mark.length;
    if (isInComment) {
      isInComment = found === -1;
      position = next;
      continue;
    }
    // A text about comments writes the bare mark as `<!--`. It holds nothing to hide.
    const isBareMark = found !== -1 && line[found - 1] === '`' && line[next] === '`';
    kept += line.slice(position, isBareMark ? next : end);
    // '<!-->' and '<!--->' are whole comments.
    const endsAtOnce = found === -1 ? null : /^-?>/.exec(line.slice(next, next + 2));
    isInComment = found !== -1 && !isBareMark && endsAtOnce === null;
    position = next + (endsAtOnce?.[0].length ?? 0);
  }
  return { kept, isInComment };
}

export interface VisibleLines {
  lines: string[];
  // True when a comment is never closed, so that everything after it is hidden.
  endsInComment: boolean;
}

export function hideInvisible(lines: string[]): VisibleLines {
  const visible = [...lines];
  let isInComment = false;
  // From a line that starts with a tag to the next blank line, backticks are ordinary text.
  let isInHtml = false;
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? '';
    isInHtml = line.trim() !== '' && (isInHtml || HTML_TAG.test(line));
    const endOfCode = isInComment || isInHtml ? null : endOfPlainCode(lines, index);
    if (endOfCode !== null) {
      index = endOfCode;
      continue;
    }
    if (!isInComment && LINK_DEFINITION.test(line.replace(MARKS_BEFORE, ''))) {
      visible[index] = '';
    } else {
      const hidden = hideInLine(line, isInComment);
      visible[index] = hidden.kept;
      isInComment = hidden.isInComment;
    }
    index += 1;
  }
  return { lines: visible, endsInComment: isInComment };
}
