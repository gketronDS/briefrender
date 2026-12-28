// Takes out of a Markdown file what nobody sees who reads its page: comments and the lines that
// only define links. Those words are not the project's explanation, and somebody could hide orders
// for a program in them. Every line stays in its place, so line numbers do not change.
//
// Both are taken out wherever they stand, in code too. To keep the ones a reader does see in an
// example, this would have to agree with GitHub about what is code in every corner of Markdown,
// and each mistake would show a hidden order. Losing a line of an example does little harm.

const COMMENT_START = '<!--';
const COMMENT_END = '-->';
// List marks and quote marks.
const MARKS_BEFORE = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+|>[ \t]*)*/;
// The first or last line of a code block. No link definition goes on over one.
const FENCE_LINE = /^ {0,3}(?:`{3,}[^`]*|~{3,}[^]*)$/;

interface HiddenLine {
  kept: string;
  isInComment: boolean;
}

function hideComments(line: string, startsInComment: boolean): HiddenLine {
  let isInComment = startsInComment;
  let kept = '';
  let position = 0;
  while (position < line.length) {
    const mark = isInComment ? COMMENT_END : COMMENT_START;
    const found = line.indexOf(mark, position);
    if (found === -1) {
      kept += isInComment ? '' : line.slice(position);
      break;
    }
    if (isInComment) {
      position = found + mark.length;
    } else {
      kept += line.slice(position, found);
      // The two dashes can belong to the end as well: '<!-->' and '<!--->' are whole comments.
      position = found + '<!'.length;
    }
    isInComment = !isInComment;
  }
  return { kept, isInComment };
}

// The line after the one where the text around `start` ends: at a blank line or at code.
function endOfText(lines: string[], start: number): number {
  let end = start + 1;
  while (end < lines.length && !/^[ \t]*$/.test(lines[end] ?? '') && !FENCE_LINE.test(lines[end] ?? '')) {
    end += 1;
  }
  return end;
}

// For each line, whether it is part of a link definition: '[docs]: https://example.com', also used
// as '[//]: # (a comment)'. The name, the address and the title can each stand on lines of their
// own, so everything goes from a line that starts with '[' to the end of that text, when ']:'
// comes after it. That can also take a footnote or a sentence such as '[Note]: it is hot.'
function findLinkDefinitions(lines: string[]): boolean[] {
  const isDefinition = lines.map(() => false);
  let start = 0;
  while (start < lines.length) {
    const end = endOfText(lines, start);
    let lastMark = end - 1;
    while (lastMark >= start && !(lines[lastMark] ?? '').includes(']:')) {
      lastMark -= 1;
    }
    let first = start;
    while (first <= lastMark && !(lines[first] ?? '').replace(MARKS_BEFORE, '').startsWith('[')) {
      first += 1;
    }
    if (first <= lastMark) {
      isDefinition.fill(true, first, end);
    }
    start = end;
  }
  return isDefinition;
}

export interface VisibleLines {
  lines: string[];
  // True when a comment is never closed, so that everything after it is hidden.
  endsInComment: boolean;
}

export function hideInvisible(lines: string[]): VisibleLines {
  const isDefinition = findLinkDefinitions(lines);
  let isInComment = false;
  const visible = lines.map((line, index) => {
    const hidden = hideComments(line, isInComment);
    isInComment = hidden.isInComment;
    return isDefinition[index] === true ? '' : hidden.kept;
  });
  return { lines: visible, endsInComment: isInComment };
}
