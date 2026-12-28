// Markdown -> blocks. This is not a full Markdown reader: it knows headings, paragraphs, lists,
// tables, code blocks, links and emphasis, and anything else stays as it was typed. Pictures are
// counted, and HTML tags are dropped; of these only headings and raised signs are understood.
import { cutTablesGap, leftOutGap } from './blocks.ts';
import type { Block, ReadBlocks } from './blocks.ts';
import { withoutEntities } from './html-entities.ts';
import { HiddenText } from './markdown-hidden-text.ts';
import { shiftedText } from './running-text.ts';
import { TableGrid } from './table-grid.ts';
import { tidyBlanks } from './tidy-blanks.ts';

// Inside a list it stands further in, as the rest of the item does. Three marks with another one
// behind them, as in '```x```', are code inside a sentence and open nothing.
const FENCE = /^(\s*)(`{3,}(?=[^`]*$)|~{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*))?$/;
const HTML_HEADING = /^\s*<h([1-6])\b[^<>]*>(.*)<\/h[1-6]>\s*$/i;
// The name that a site gives a heading for links to it, as in '## Costs [#costs]' or '{#costs}'.
const HEADING_NAME = /\s{1,5}(?:\[#[\w-]{1,100}\]|\{#[\w-]{1,100}\})\s{0,5}$/;
// A line under a text that makes it a heading; on its own, '---' only draws a line.
const UNDERLINE = /^ {0,3}(=+|-{2,})\s*$/;
const DRAWN_LINE = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const LIST_ITEM = /^(\s*)(?:[-*+]|(\d{1,9})[.)])\s+(.*)$/;
const INDENTED_CODE = /^(?: {4}|\t)/;
// '[name]: https://a.b "Title"' only serves other links. '[Note]: this costs more' is a sentence.
const LINK_TARGET = /^ {0,3}\[[^\]^][^\]]*\]:\s*\S+(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*$/;
// The words of a footnote stand behind its mark: '[^1]: Before taxes.'
const FOOTNOTE = /^ {0,3}\[\^([^\]]{1,60})\]:\s*/;

// The line of a table that stands under its names: '| --- | :-: |'.
function isTableRule(line: string): boolean {
  return line.includes('-') && /^[\s|:-]+$/.test(line);
}

interface OpenBlock {
  kind: 'text' | 'list' | 'table' | 'code';
  lines: string[];
}

interface OpenFence {
  // Only as many of the same marks close it.
  marks: string;
  indent: number;
  // How many quotation marks stand before each of its lines.
  quoteDepth: number;
}

export function readMarkdown(source: string): ReadBlocks {
  return new MarkdownReader(withoutFrontMatter(source.replace(/\r\n?/g, '\n').split('\n'))).read();
}

class MarkdownReader {
  readonly #lines: string[];
  readonly #hidden: HiddenText;
  // The names of the footnotes that have words; only these are marks where they stand in a text.
  readonly #footnotes: ReadonlySet<string>;
  #previousIsBlank = true;
  // How far in the words of each open list item stand, the innermost last. A line that stands as
  // far in belongs to the item.
  readonly #itemWidths: number[] = [];
  readonly #blocks: Block[] = [];
  #title: string | null = null;
  #pictureCount = 0;
  #cutTableCount = 0;
  // The lines of the paragraph, list or table that is still open.
  #open: OpenBlock | null = null;
  #fence: OpenFence | null = null;
  readonly #steps = new StepNumbers();

  constructor(lines: string[]) {
    this.#lines = lines.map(withLeadingBlanks);
    this.#hidden = new HiddenText(this.#lines);
    this.#footnotes = new Set(lines.flatMap((line) => FOOTNOTE.exec(line)?.[1] ?? []));
  }

  read(): ReadBlocks {
    for (const [index, line] of this.#lines.entries()) {
      if (this.#fence !== null && this.#takeCode(this.#fence, line)) {
        this.#previousIsBlank = false;
        continue;
      }
      if (!this.#hidden.isOpen) {
        this.#leaveItems(withoutQuoteMarks(line));
      }
      const isCode = !this.#hidden.isOpen && this.#isIndentedCode(withoutQuoteMarks(line));
      const shown = isCode ? line : this.#hidden.shownOf(line, index);
      this.#takeLine(shown, withoutQuoteMarks(this.#lines[index + 1] ?? ''));
      this.#previousIsBlank = withoutQuoteMarks(shown).trim() === '';
    }
    this.#close();
    const gaps = [...leftOutGap(this.#pictureCount, 'picture', 'pictures', 'pictures_left_out'), ...cutTablesGap(this.#cutTableCount)];
    return { title: this.#title, blocks: this.#blocks, gaps };
  }

  // A line while a block of code is open. False when the line does not belong to it: a block that
  // began inside a quotation ends with the quotation.
  #takeCode(fence: OpenFence, typed: string): boolean {
    const { depth, words } = splitQuoteMarks(typed, fence.quoteDepth);
    if (depth < fence.quoteDepth) {
      this.#close();
      this.#fence = null;
      return false;
    }
    const [, , marks, afterMarks = ''] = FENCE.exec(words) ?? [];
    if (marks?.startsWith(fence.marks) && afterMarks.trim() === '') {
      this.#close();
      this.#fence = null;
    } else {
      this.#add('code', withoutIndent(words, fence.indent));
    }
    return true;
  }

  get #itemWidth(): number {
    return this.#itemWidths.at(-1) ?? 0;
  }

  // Ends the items that the line stands further out than. A line that only goes on with the words
  // before it can stand anywhere.
  #leaveItems(line: string): void {
    const startsSomething = this.#previousIsBlank || [HEADING, DRAWN_LINE, FENCE, LIST_ITEM].some((pattern) => pattern.test(line));
    while (startsSomething && line.trim() !== '' && this.#itemWidth > blanksBefore(line)) {
      this.#itemWidths.pop();
    }
  }

  // Lines that stand four blanks further in than the text around them show code, unless they go
  // on with a paragraph.
  #isIndentedCode(line: string): boolean {
    const inItem = withoutIndent(line, this.#itemWidth);
    const isNestedItem = this.#itemWidth > 0 && this.#open?.kind !== 'code' && LIST_ITEM.test(inItem);
    return INDENTED_CODE.test(inItem) && line.trim() !== '' && !isNestedItem && (this.#previousIsBlank || this.#open?.kind === 'code');
  }

  #takeLine(typed: string, nextLine: string): void {
    const line = withoutQuoteMarks(typed);
    // A block of code can begin right behind the mark of a list item.
    const itemWords = LIST_ITEM.exec(line)?.[3];
    const isItemWithCode = itemWords !== undefined && FENCE.test(itemWords);
    const [, indent = '', marks] = FENCE.exec(isItemWithCode ? itemWords : line) ?? [];
    if (marks !== undefined && (isItemWithCode || !this.#isIndentedCode(line))) {
      this.#close();
      if (isItemWithCode) {
        this.#itemWidths.push(line.length - itemWords.length);
      }
      this.#fence = { marks, indent: isItemWithCode ? this.#itemWidth : indent.length, quoteDepth: splitQuoteMarks(typed, Infinity).depth };
      return;
    }
    const open = this.#open;
    const underline = open?.kind === 'text' && !this.#previousIsBlank ? UNDERLINE.exec(line)?.[1] : undefined;
    if (underline !== undefined && open !== null) {
      this.#open = null;
      this.#addHeading(underline.startsWith('=') ? 1 : 2, open.lines.join(' '));
      return;
    }
    const heading = HEADING.exec(line);
    const htmlHeading = HTML_HEADING.exec(line);
    if (heading !== null || htmlHeading !== null) {
      this.#close();
      this.#addHeading(heading !== null ? (heading[1] ?? '').length : Number(htmlHeading?.[1]), heading !== null ? withoutEndMarks(heading[2] ?? '') : (htmlHeading?.[2] ?? ''));
      return;
    }
    if (line.trim() === '') {
      // A list or indented code goes on after an empty line; what comes next decides.
      if (open?.kind === 'text' || open?.kind === 'table') this.#close();
      if (open?.kind === 'code') this.#add('code', '');
      return;
    }
    if (DRAWN_LINE.test(line) || LINK_TARGET.test(line)) {
      this.#close();
      return;
    }
    if (FOOTNOTE.test(line)) {
      this.#close();
      this.#add('text', line.replace(FOOTNOTE, ''));
      return;
    }
    this.#takeWords(line, nextLine);
  }

  #takeWords(line: string, nextLine: string): void {
    const open = this.#open;
    const startsTable = line.includes('|') && nextLine.includes('|') && isTableRule(nextLine);
    if (startsTable || (open?.kind === 'table' && line.includes('|'))) {
      this.#add('table', line);
      return;
    }
    const item = LIST_ITEM.exec(line);
    // In the middle of a paragraph, '2019. We grew' is the end of a sentence and the next one.
    const isMidSentence = open?.kind === 'text' && !this.#previousIsBlank && item?.[2] !== undefined && item[2] !== '1';
    if (item !== null && !isMidSentence && !this.#isIndentedCode(line)) {
      const mark = item[2] === undefined ? '•' : `${this.#steps.next((item[1] ?? '').length, item[2])}.`;
      this.#itemWidths.push(line.length - (item[3] ?? '').length);
      this.#add('list', `${mark} ${item[3] ?? ''}`);
    } else if (this.#isIndentedCode(line)) {
      this.#add('code', withoutIndent(line, this.#itemWidth).replace(INDENTED_CODE, ''));
    } else if (open?.kind === 'list' && (!this.#previousIsBlank || /^\s{2,}/.test(line))) {
      // The rest of the item above.
      open.lines[open.lines.length - 1] += ` ${line.trim()}`;
    } else {
      this.#steps.startAgain();
      this.#add('text', line);
    }
  }

  // Adds to the open block when it is of this kind, and starts one otherwise.
  #add(kind: OpenBlock['kind'], line: string): void {
    if (this.#open?.kind !== kind) {
      this.#close();
      this.#open = { kind, lines: [] };
    }
    this.#open?.lines.push(line);
  }

  #close(): void {
    const open = this.#open;
    this.#open = null;
    switch (open?.kind) {
      case 'table':
        this.#addTable(open.lines);
        break;
      case 'code':
        this.#blocks.push({ kind: 'code', text: open.lines.join('\n') });
        break;
      case 'text':
        this.#addParagraph(open.lines.join(' '));
        break;
      case 'list':
        this.#pictureCount += open.lines.reduce((count, item) => count + countPictures(item), 0);
        this.#blocks.push({ kind: 'list', text: open.lines.map((item) => this.#wordsOf(item)).filter((item) => item !== '').join('\n') });
        break;
    }
  }

  // The lines of a paragraph are one text: a tag or a link can go over several of them.
  #addParagraph(typed: string): void {
    const heading = HTML_HEADING.exec(typed);
    if (heading !== null) {
      this.#addHeading(Number(heading[1]), heading[2] ?? '');
      return;
    }
    this.#pictureCount += countPictures(typed);
    this.#blocks.push({ kind: 'text', text: this.#wordsOf(typed) });
  }

  #wordsOf(typed: string): string {
    return inlineText(typed, this.#footnotes);
  }

  #addHeading(level: number, withName: string): void {
    const typed = withName.replace(HEADING_NAME, '');
    this.#steps.startAgain();
    this.#pictureCount += countPictures(typed);
    const text = this.#wordsOf(typed);
    this.#title ??= level === 1 && text !== '' ? text : null;
    this.#blocks.push({ kind: 'heading', level, text });
  }

  #addTable(lines: string[]): void {
    const grid = new TableGrid();
    // The second line only draws the rule under the names.
    for (const line of lines.filter((_line, index) => index !== 1)) {
      this.#pictureCount += countPictures(line);
      grid.startRow();
      for (const cell of tableCells(line)) {
        grid.addCell(this.#wordsOf(cell));
      }
    }
    this.#cutTableCount += grid.isCut ? 1 : 0;
    this.#blocks.push({ kind: 'table', rows: grid.finished() });
  }
}

// Many people type '1.' before every step and leave the counting to the program that shows it.
class StepNumbers {
  // For each indentation, the number that was typed last and the one that it stood for.
  readonly #last = new Map<number, { typed: string; shown: number }>();

  next(indent: number, typed: string): number {
    const last = this.#last.get(indent);
    const shown = last?.typed === typed ? last.shown + 1 : Number(typed);
    this.#last.set(indent, { typed, shown });
    // The steps inside the one before begin again.
    for (const deeper of [...this.#last.keys()].filter((other) => other > indent)) {
      this.#last.delete(deeper);
    }
    return shown;
  }

  startAgain(): void {
    this.#last.clear();
  }
}

// The marks of a quotation, at most `most` of them, and what stands behind them.
function splitQuoteMarks(line: string, most: number): { depth: number; words: string } {
  let depth = 0;
  let position = 0;
  while (depth < most) {
    const mark = /^ {0,3}> ?/.exec(line.slice(position, position + 5))?.[0];
    if (mark === undefined) {
      break;
    }
    depth += 1;
    position += mark.length;
  }
  return { depth, words: line.slice(position) };
}

// The marks of a quotation go; what it says stays.
function withoutQuoteMarks(line: string): string {
  const { depth, words } = splitQuoteMarks(line, Infinity);
  // GitHub writes '> [!TIP]' above a coloured note.
  return depth > 0 && /^\[![A-Z]{1,20}\]\s*$/.test(words) ? '' : words;
}

function withoutIndent(line: string, width: number): string {
  return line.slice(Math.min(blanksBefore(line), width));
}

function blanksBefore(line: string): number {
  return /^\s*/.exec(line)?.[0].length ?? 0;
}

// A tab goes on to the next fourth place, as it does for Markdown.
function withLeadingBlanks(line: string): string {
  return line.replace(/^ {0,3}\t[ \t]*/, (blanks) => {
    let width = 0;
    for (const blank of blanks) {
      width = blank === '\t' ? width + 4 - (width % 4) : width + 1;
    }
    return ' '.repeat(width);
  });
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
  return inner.split(/(?<!\\)\|/);
}

// In every pattern below the repeated part cannot hold the sign that starts it, so a hostile line
// of a hundred thousand such signs is still read in one pass.
const PICTURE = /!\[[^[\]]*\](?:\([^()]*\)|\[[^[\]]*\])|<img\b[^<>]*>/gi;
const LINK = /\[([^[\]]*)\](?:\([^()]*(?:\([^()]*\)[^()]*)?\)|\[[^[\]]*\])/g;
const WEB_LINK = /<(https?:\/\/[^<>\s]+)>/g;
// A letter must follow at once, so 'a < b and c > d' stays as it is.
// Raised and lowered signs, also as a link to a footnote.
const SHIFTED = /<(sup|sub)\b[^<>]{0,300}>(?:<a\b[^<>]{0,500}>)?((?:[^<>]|<\/?(?!su[pb]\b)[a-z]{1,10}>){0,100})<\/su[pb]>/gi;
const FOOTNOTE_MARK = /\[\^([^[\]]{1,60})\]/g;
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

function writeShifted(_match: string, tag: string, typed: string, position: number, whole: string): string {
  const text = typed.replace(/<[^<>]*>/g, '');
  return shiftedText(whole.slice(Math.max(0, position - 60), position), tag.toLowerCase() === 'sup' ? 'raised' : 'lowered', text);
}

function inlineText(line: string, footnotes: ReadonlySet<string>): string {
  const held: string[] = [];
  const hold = (_match: string, typed: string): string => `\ue000${held.push(typed) - 1}\ue001`;
  let text = line.replace(/[\ue000\ue001]/g, '').replace(INLINE_CODE, hold).replace(ESCAPED_SIGN, hold);
  // Pictures first: a badge is a picture inside a link.
  text = text.replace(PICTURE, '').replace(LINK, '$1').replace(FOOTNOTE_MARK, (mark, name: string) => (footnotes.has(name) ? '' : mark)).replace(WEB_LINK, hold);
  text = text.replace(SHIFTED, writeShifted).replace(HTML_TAG, ' ');
  for (const mark of EMPHASIS) {
    text = text.replace(mark, '$1');
  }
  text = withoutEntities(text).replace(HELD_PLACE, (_match, index: string) => held[Number(index)] ?? '');
  const words = tidyBlanks(text);
  // What is left of an item that held only a picture.
  return words === '•' ? '' : words;
}
