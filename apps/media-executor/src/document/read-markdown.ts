// Markdown -> blocks. This is not a full Markdown reader: it knows headings, paragraphs, lists,
// tables, code blocks, links and emphasis, and anything else stays as it was typed. Pictures are
// counted, and HTML tags are dropped and never interpreted.
import { leftOutGap } from './blocks.ts';
import type { Block, ReadBlocks } from './blocks.ts';
import { withoutEntities } from './html-entities.ts';

// Inside a list it stands further in, as the rest of the item does.
const FENCE = /^(\s*)(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*))?$/;
// A line under a text that makes it a heading; on its own, '---' only draws a line.
const UNDERLINE = /^ {0,3}(=+|-{2,})\s*$/;
const DRAWN_LINE = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])\s+/;
const INDENTED_CODE = /^(?: {4}|\t)/;
// [name]: https://… lines only serve other links.
const LINK_TARGET = /^ {0,3}\[[^\]]+\]:\s/;

// The line of a table that stands under its names: '| --- | :-: |'.
function isTableRule(line: string): boolean {
  return line.includes('-') && /^[\s|:-]+$/.test(line);
}

export function readMarkdown(source: string): ReadBlocks {
  const lines = withoutFrontMatter(source.replace(/\r\n?/g, '\n').split('\n'));
  const blocks: Block[] = [];
  let title: string | null = null;
  let pictureCount = 0;
  // The lines of the paragraph, list or table that is still open.
  let open: { kind: 'text' | 'list' | 'table' | 'code'; lines: string[] } | null = null;
  // The marks that opened a block of code; only as many of the same marks close it.
  let fence: { marks: string; indent: number } | null = null;
  let isInComment = false;

  const close = (): void => {
    if (open === null) {
      return;
    }
    if (open.kind === 'table') {
      blocks.push({ kind: 'table', rows: open.lines.filter((line) => !isTableRule(line)).map(tableCells) });
    } else if (open.kind === 'code') {
      blocks.push({ kind: 'code', text: open.lines.join('\n') });
    } else {
      // The lines of a paragraph are one text: a tag or a link can go over several of them.
      const typed = open.kind === 'text' ? [open.lines.join(' ')] : open.lines;
      pictureCount += typed.reduce((count, text) => count + countPictures(text), 0);
      const texts = typed.map(inlineText).filter((text) => text !== '');
      blocks.push({ kind: open.kind, text: texts.join('\n') });
    }
    open = null;
  };
  const addHeading = (level: number, typed: string): void => {
    pictureCount += countPictures(typed);
    const text = inlineText(typed);
    title ??= level === 1 && text !== '' ? text : null;
    blocks.push({ kind: 'heading', level, text });
  };
  // Adds to the open block when it is of this kind, and starts one otherwise.
  const add = (kind: 'text' | 'list' | 'table' | 'code', line: string): void => {
    if (open?.kind !== kind) {
      close();
      open = { kind, lines: [] };
    }
    open.lines.push(line);
  };

  for (const [index, typedLine] of lines.entries()) {
    // The marks of a quotation go; what it says stays.
    const line: string = fence === null ? withoutQuoteMarks(typedLine) : typedLine;
    const [, indent = '', marks, afterMarks = ''] = FENCE.exec(line) ?? [];
    if (fence !== null) {
      if (marks?.startsWith(fence.marks) && afterMarks.trim() === '') {
        close();
        fence = null;
      } else {
        add('code', withoutIndent(line, fence.indent));
      }
      continue;
    }
    if (isInComment || line.trimStart().startsWith('<!--')) {
      isInComment = !line.includes('-->');
      continue;
    }
    if (marks !== undefined) {
      close();
      fence = { marks, indent: indent.length };
      continue;
    }
    const current = open as { kind: string; lines: string[] } | null;
    const previousIsBlank = (lines[index - 1] ?? '').trim() === '';
    const underline = current?.kind === 'text' && !previousIsBlank ? UNDERLINE.exec(line)?.[1] : undefined;
    if (underline !== undefined && current !== null) {
      const typed = current.lines.join(' ');
      open = null;
      addHeading(underline.startsWith('=') ? 1 : 2, typed);
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading !== null) {
      close();
      addHeading((heading[1] ?? '').length, withoutEndMarks(heading[2] ?? ''));
      continue;
    }
    const nextLine = lines[index + 1] ?? '';
    const startsTable = line.includes('|') && nextLine.includes('|') && isTableRule(nextLine);
    if (line.trim() === '') {
      // A list or indented code goes on after an empty line; what comes next decides.
      if (current?.kind === 'text' || current?.kind === 'table') close();
      if (current?.kind === 'code') add('code', '');
    } else if (DRAWN_LINE.test(line) || LINK_TARGET.test(line)) {
      close();
    } else if (startsTable || (current?.kind === 'table' && line.includes('|'))) {
      add('table', line);
    } else if (LIST_ITEM.test(line)) {
      add('list', `• ${line.replace(LIST_ITEM, '')}`);
    } else if (current?.kind === 'list' && (!previousIsBlank || /^\s{2,}/.test(line))) {
      // The rest of the item above.
      current.lines[current.lines.length - 1] += ` ${line.trim()}`;
    } else if (INDENTED_CODE.test(line) && (previousIsBlank || current?.kind === 'code')) {
      add('code', line.replace(INDENTED_CODE, ''));
    } else {
      add('text', line);
    }
  }
  close();
  return { title, blocks, gaps: leftOutGap(pictureCount, 'picture', 'pictures', 'pictures_left_out') };
}

function withoutQuoteMarks(line: string): string {
  const words = line.replace(/^ {0,3}(?:> ?)+/, '');
  // GitHub writes '> [!TIP]' above a coloured note.
  return words !== line && /^\[![A-Z]{1,20}\]\s*$/.test(words) ? '' : words;
}

function withoutIndent(line: string, width: number): string {
  const blanks = /^\s*/.exec(line)?.[0].length ?? 0;
  return line.slice(Math.min(blanks, width));
}

// Settings between two '---' lines at the very top, which many site builders use.
function withoutFrontMatter(lines: string[]): string[] {
  if (lines[0]?.trimEnd() !== '---') {
    return lines;
  }
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === '---');
  const looksLikeSettings = /^[\w-]+\s*:/.test(lines[1] ?? '');
  return end > 0 && looksLikeSettings ? lines.slice(end + 1) : lines;
}

// '## Costs ##' may end with the same marks as it starts.
function withoutEndMarks(heading: string): string {
  const words = heading.trim().split(/\s+/);
  const last = words.at(-1) ?? '';
  return /^#+$/.test(last) ? words.slice(0, -1).join(' ') : heading;
}

function tableCells(line: string): string[] {
  const inner = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  return inner.split(/(?<!\\)\|/).map(inlineText);
}

// In every pattern below the repeated part cannot hold the sign that starts it, so a hostile line
// of a hundred thousand such signs is still read in one pass.
const PICTURE = /!\[[^[\]]*\](?:\([^()]*\)|\[[^[\]]*\])|<img\b[^<>]*>/gi;
const LINK = /\[([^[\]]*)\](?:\([^()]*(?:\([^()]*\)[^()]*)?\)|\[[^[\]]*\])/g;
const WEB_LINK = /<(https?:\/\/[^<>\s]+)>/g;
// A letter must follow at once, so 'a < b and c > d' stays as it is.
const HTML_TAG = /<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/gi;
const INLINE_CODE = /`+([^`]*)`+/g;
// Marks count only outside words, so 'total_sales_net' and '2**3' are left alone.
const EMPHASIS = [
  /(?<![\w*])\*\*(?=\S)([^*]*)\*\*(?![\w*])/g,
  /(?<![\w*])\*(?=\S)([^*]*)\*(?![\w*])/g,
  /(?<!\w)__(?=\S)([^_]*)__(?!\w)/g,
  /(?<!\w)_(?=\S)([^_]*)_(?!\w)/g,
];
const ESCAPED_SIGN = /\\([\\`*_{}[\]()#+\-.!|<>~$])/g;
// Holds the place of text that is to stay as typed, with signs that no text has.
const HELD_PLACE = /\ue000(\d+)\ue001/g;

function countPictures(line: string): number {
  return line.match(PICTURE)?.length ?? 0;
}

export function inlineText(line: string): string {
  const held: string[] = [];
  const hold = (_match: string, typed: string): string => `\ue000${held.push(typed) - 1}\ue001`;
  let text = line.replace(/[\ue000\ue001]/g, '').replace(INLINE_CODE, hold).replace(ESCAPED_SIGN, hold);
  // Pictures first: a badge is a picture inside a link.
  text = text.replace(PICTURE, '').replace(LINK, '$1').replace(WEB_LINK, hold).replace(HTML_TAG, ' ');
  for (const mark of EMPHASIS) {
    text = text.replace(mark, '$1');
  }
  text = withoutEntities(text).replace(HELD_PLACE, (_match, index: string) => held[Number(index)] ?? '');
  const words = text.split(/\s+/).filter((word) => word !== '').join(' ');
  // What is left of an item that held only a picture.
  return words === '•' ? '' : words;
}
