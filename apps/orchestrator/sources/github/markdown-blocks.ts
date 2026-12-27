// Splits a Markdown file into its blocks (paragraphs, lists, tables, code), each with the lines
// it came from and the headings above it. The text is never changed: a block is the file's own
// lines, so that anybody can open the file and find the same words.
//
// It is not a complete Markdown reader. It only has to find where blocks begin and end, and to
// leave out what carries no words: badges, pictures, comments and rows of links.

export type BlockKind = 'text' | 'list' | 'table' | 'code';

export interface MarkdownBlock {
  kind: BlockKind;
  text: string;
  // From the outermost to the nearest.
  headings: string[];
  // Counted from 1; both are part of the block.
  firstLine: number;
  lastLine: number;
}

interface OpenHeading {
  level: number;
  text: string;
}

const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*)$/;
const UNDERLINE = /^ {0,3}(=+|-+)[ \t]*$/;
const FENCE = /^[ \t]*(`{3,}|~{3,})/;
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+/;
const TABLE_ROW = /^[ \t]*\|/;
const HTML_START = /^[ \t]*<[/!a-zA-Z]/;
// Fewer words than this, once links and tags are gone, is navigation and not an explanation.
const FEWEST_WORDS_IN_HTML = 6;
const FEWEST_WORDS_IN_LEAD_IN = 9;
// Enough of a block to see whether it says anything. The patterns that look for tags and links
// can be slow on a very long text made for that, so they never see one.
const LOOKED_AT = 4_000;
const LONGEST_HEADING = 300;

export function splitLines(text: string): string[] {
  return text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
}

function isBlank(line: string): boolean {
  return line.trim() === '';
}

// '## [Use it](docs/use.md) #' reads 'Use it'.
export function headingText(raw: string): string {
  return raw
    .slice(0, LONGEST_HEADING)
    .replace(/[ \t]+#+[ \t]*$/, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^<>]*>/g, '')
    .replace(/[*`]/g, '')
    .trim();
}

function countWords(text: string): number {
  return text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0;
}

// What a reader would see of the lines when pictures, badges, comments and tags are gone.
function visibleText(text: string): string {
  return text
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/!\[[^\]]*\]\[[^\]]*\]/g, '')
    .replace(/<[^<>]*>/g, '')
    .replace(/^[ \t]*\[[^\]]+\]:.*$/gm, '')
    // What is left of a badge once its picture is gone: a link with no words.
    .replace(/\[\s*\]\([^)]*\)/g, '')
    .replace(/\[\s*\]\[[^\]]*\]/g, '');
}

function saysSomething(kind: BlockKind, wholeText: string): boolean {
  const text = wholeText.slice(0, LOOKED_AT);
  if (kind === 'code') {
    return !isBlank(text);
  }
  const startsWithHtml = HTML_START.test(text);
  if (startsWithHtml) {
    const withoutLinks = text.replace(/<a\b[\s\S]*?(?:<\/a>|$)/gi, '');
    return countWords(visibleText(withoutLinks)) >= FEWEST_WORDS_IN_HTML;
  }
  return countWords(visibleText(text)) > 0;
}

// "Run it on your own machine:" says nothing without what comes after it.
function isBareLeadIn(kind: BlockKind, text: string): boolean {
  return kind === 'text' && text.trimEnd().endsWith(':') && countWords(text.slice(0, LOOKED_AT)) < FEWEST_WORDS_IN_LEAD_IN;
}

// The line after the end of a code block that opens at `start`. One that is never closed runs to
// the end of the file, as Markdown says.
function endOfFence(lines: string[], start: number): number {
  const mark = FENCE.exec(lines[start] ?? '')?.[1] ?? '';
  for (let index = start + 1; index < lines.length; index += 1) {
    const closing = (lines[index] ?? '').trim();
    const isClosing = closing.length >= mark.length && closing === (mark[0] ?? '`').repeat(closing.length);
    if (isClosing) {
      return index + 1;
    }
  }
  return lines.length;
}

function endOfComment(lines: string[], start: number): number {
  const end = lines.findIndex((line, index) => index >= start && line.includes('-->'));
  return end === -1 ? lines.length : end + 1;
}

// A list goes on over blank lines as long as the next line is another item or is indented.
function endOfList(lines: string[], start: number): number {
  let end = start + 1;
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (isBlank(line)) {
      continue;
    }
    const followsBlankLine = isBlank(lines[index - 1] ?? '');
    const isIndented = /^(?: {2,}|\t)/.test(line);
    const continuesParagraph = !followsBlankLine && !HEADING.test(line) && !FENCE.test(line);
    if (!LIST_ITEM.test(line) && !isIndented && !continuesParagraph) {
      break;
    }
    end = index + 1;
  }
  return end;
}

function nextFilledLine(lines: string[], start: number): number {
  let index = start;
  while (index < lines.length && isBlank(lines[index] ?? '')) {
    index += 1;
  }
  return index;
}

function endOfTable(lines: string[], start: number): number {
  let end = start + 1;
  while (TABLE_ROW.test(lines[end] ?? '')) {
    end += 1;
  }
  return end;
}

function endOfParagraph(lines: string[], start: number): number {
  let end = start + 1;
  while (end < lines.length) {
    const line = lines[end] ?? '';
    if (isBlank(line) || HEADING.test(line) || FENCE.test(line) || LIST_ITEM.test(line) || TABLE_ROW.test(line)) {
      break;
    }
    end += 1;
  }
  return end;
}

// Settings between two '---' lines at the very top belong to a website, not to the reader.
function endOfFrontMatter(lines: string[]): number {
  if (lines[0]?.trim() !== '---') {
    return 0;
  }
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
  return end === -1 ? 0 : end + 1;
}

export function readMarkdownBlocks(text: string): MarkdownBlock[] {
  const lines = splitLines(text);
  const blocks: MarkdownBlock[] = [];
  let openHeadings: OpenHeading[] = [];

  const openHeading = (level: number, raw: string) => {
    openHeadings = [...openHeadings.filter((heading) => heading.level < level), { level, text: headingText(raw) }];
  };
  const addBlock = (kind: BlockKind, start: number, end: number) => {
    const blockText = lines.slice(start, end).join('\n');
    if (saysSomething(kind, blockText) && !isBareLeadIn(kind, blockText)) {
      const headings = openHeadings.map((heading) => heading.text).filter((heading) => heading !== '');
      blocks.push({ kind, text: blockText, headings, firstLine: start + 1, lastLine: end });
    }
  };

  let index = endOfFrontMatter(lines);
  while (index < lines.length) {
    const line = lines[index] ?? '';
    const heading = HEADING.exec(line);
    if (isBlank(line)) {
      index += 1;
    } else if (heading !== null) {
      openHeading(heading[1]?.length ?? 1, heading[2] ?? '');
      index += 1;
    } else if (FENCE.test(line)) {
      const end = endOfFence(lines, index);
      addBlock('code', index, end);
      index = end;
    } else if (line.trimStart().startsWith('<!--')) {
      index = endOfComment(lines, index);
    } else if (LIST_ITEM.test(line)) {
      const end = endOfList(lines, index);
      addBlock('list', index, end);
      index = end;
    } else if (TABLE_ROW.test(line)) {
      const end = endOfTable(lines, index);
      addBlock('table', index, end);
      index = end;
    } else {
      const end = endOfParagraph(lines, index);
      const underline = UNDERLINE.exec(lines[end - 1] ?? '');
      const isUnderlinedHeading = end - index === 2 && underline !== null;
      if (isUnderlinedHeading) {
        openHeading(underline[1]?.startsWith('=') ? 1 : 2, line);
        index = end;
        continue;
      }
      // A sentence that announces a list belongs to it, so both become one block.
      const listStart = nextFilledLine(lines, end);
      const announcesList = (lines[end - 1] ?? '').trimEnd().endsWith(':') && LIST_ITEM.test(lines[listStart] ?? '');
      const blockEnd = announcesList ? endOfList(lines, listStart) : end;
      addBlock(announcesList ? 'list' : 'text', index, blockEnd);
      index = blockEnd;
    }
  }
  return blocks;
}
