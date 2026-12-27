// The comment at the top of a program, which often says in a few lines what it is for. The
// program is only read as text.
import { splitLines } from './markdown-blocks.ts';

export interface LineSpan {
  text: string;
  // Counted from 1; both are part of the span.
  firstLine: number;
  lastLine: number;
}

const SKIPPED_FIRST_LINES = /^(?:#!|# -\*-|["']use \w+["'];?$|#\[|#!\[|\/\/go:|\/\/ ?@ts-|\/\* ?eslint)/;
const LINE_COMMENT = /^\s*(?:\/\/|#(?!\[|include|define|pragma))/;
const LEGAL_WORDS = /copyright|licen[cs]ed? under|spdx-|all rights reserved/i;
const FEWEST_WORDS = 5;

function endOfDelimited(lines: string[], start: number, opening: string, closing: string): number {
  const firstLine = lines[start] ?? '';
  const afterOpening = firstLine.slice(firstLine.indexOf(opening) + opening.length);
  if (afterOpening.includes(closing)) {
    return start + 1;
  }
  let end = start + 1;
  while (end < lines.length && !lines[end]?.includes(closing)) {
    end += 1;
  }
  // A comment that is never closed runs to the end of the file, where a last line can be empty.
  return end < lines.length ? end + 1 : lines.findLastIndex((line) => line.trim() !== '') + 1;
}

// The line after the comment that starts at `start`, or null when no comment starts there.
function endOfComment(lines: string[], start: number): number | null {
  const line = (lines[start] ?? '').trimStart();
  if (line.startsWith('/*')) {
    return endOfDelimited(lines, start, '/*', '*/');
  }
  for (const quotes of ['"""', "'''"]) {
    if (line.startsWith(quotes)) {
      return endOfDelimited(lines, start, quotes, quotes);
    }
  }
  let end = start;
  while (LINE_COMMENT.test(lines[end] ?? '')) {
    end += 1;
  }
  return end === start ? null : end;
}

// The words of the comment, one line for each of its lines: without the marks that make it a
// comment and without backticks around a name, which nobody copies who quotes it.
function wordsOfComment(lines: string[]): string {
  const first = (lines[0] ?? '').trimStart();
  const isStarred = first.startsWith('/*');
  const isQuoted = first.startsWith('"""') || first.startsWith("'''");
  const words = lines.map((wholeLine) => {
    const line = wholeLine.trim();
    if (isStarred) {
      const withoutEnd = line.endsWith('*/') ? line.slice(0, -'*/'.length) : line;
      return withoutEnd.replace(/^(?:\/\*+!?|\*(?!\*))[ \t]?/, '').trimEnd();
    }
    const withoutMarks = isQuoted ? line.replace(/^(?:"""|''')|(?:"""|''')$/g, '') : line.replace(/^(?:\/\/[/!]*|#+!?)[ \t]?/, '');
    return withoutMarks.trimEnd();
  });
  return words.join('\n').replace(/`([^`\n]+)`/g, '$1');
}

// Whether something follows the closing mark on the last line. A comment of '//' or '#' lines has
// no closing mark: each of its lines is comment to the end.
function hasCodeAfterEnd(lines: string[], start: number, end: number): boolean {
  const opening = /^(?:\/\*|"""|''')/.exec((lines[start] ?? '').trimStart())?.[0];
  if (opening === undefined) {
    return false;
  }
  const closing = opening === '/*' ? '*/' : opening;
  const lastLine = lines[end - 1] ?? '';
  const isOnOneLine = end - 1 === start;
  const from = isOnOneLine ? lastLine.indexOf(opening) + opening.length : 0;
  const closingAt = lastLine.indexOf(closing, from);
  return closingAt !== -1 && lastLine.slice(closingAt + closing.length).trim() !== '';
}

export function readOpeningComment(program: string): LineSpan | null {
  const lines = splitLines(program);
  let index = 0;
  while (index < lines.length) {
    const line = (lines[index] ?? '').trim();
    if (line === '' || SKIPPED_FIRST_LINES.test(line)) {
      index += 1;
      continue;
    }
    const end = endOfComment(lines, index);
    if (end === null) {
      return null;
    }
    // Code on the comment's last line would be copied with it, and it can be anything.
    if (hasCodeAfterEnd(lines, index, end)) {
      return null;
    }
    const text = lines.slice(index, end).join('\n');
    const wordCount = text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
    // A legal notice often stands above the comment that explains.
    if (!LEGAL_WORDS.test(text) && wordCount >= FEWEST_WORDS) {
      return { text: wordsOfComment(lines.slice(index, end)), firstLine: index + 1, lastLine: end };
    }
    index = end;
  }
  return null;
}
