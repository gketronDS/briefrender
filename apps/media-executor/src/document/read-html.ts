// A web page -> blocks: the words a reader came for, without the menus around them. No script is
// run, no style is applied and nothing else is fetched. Text that the page itself hides is left
// out, because a person who opens the page would never see it.
import type { MaterialGap } from '../../../../packages/contracts/src/source-material.ts';
import { cutTablesGap, leftOutGap } from './blocks.ts';
import type { Block, ReadBlocks } from './blocks.ts';
import { HiddenPart } from './hidden-part.ts';
import { htmlPieces } from './html-pieces.ts';
import type { HtmlPiece } from './html-pieces.ts';
import { PageTable } from './page-table.ts';
import { RunningText } from './running-text.ts';
import type { Shift } from './running-text.ts';
import { tidyBlanks } from './tidy-blanks.ts';

// Never part of what a page says.
const ALWAYS_LEFT_OUT: ReadonlySet<string> = new Set([
  'script', 'style', 'noscript', 'template', 'textarea', 'select', 'button', 'svg', 'math', 'iframe', 'object', 'canvas', 'dialog', 'nav', 'xmp', 'noembed', 'noframes',
]);
const NO_CLOSING_TAG: ReadonlySet<string> = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
// Tags inside a sentence. Any other tag ends the paragraph.
const INLINE: ReadonlySet<string> = new Set([
  'a', 'abbr', 'b', 'bdi', 'bdo', 'cite', 'code', 'data', 'del', 'dfn', 'em', 'font', 'i', 'ins', 'kbd', 'label', 'mark', 'q', 's', 'samp', 'small', 'span',
  'strong', 'sub', 'sup', 'time', 'tt', 'u', 'var', 'wbr', 'img', 'picture', 'source',
]);
const PICTURES: ReadonlySet<string> = new Set(['img', 'svg', 'canvas', 'video', 'object']);
const HEADING = /^h([1-6])$/;
// Words for screen readers only, such as the description of a video. The names are those of the
// common style kits; no style is applied here, so other names stay unknown.
const HIDING_CLASS = /(?:^|\s)(?:sr-only|visually-hidden|visuallyhidden|screen-reader-text)(?:\s|$)/;
const HIDING_STYLE = /(?:display\s{0,5}:\s{0,5}none|visibility\s{0,5}:\s{0,5}hidden)/i;
// The sign that many sites put after a heading, with a link to it.
const HEADING_LINK = /^[\s#¶§🔗\u200b]*$/u;
// What a button in a heading does, where it is not the heading itself.
const BUTTON_COMMAND = /^\s*(?:copy|copied|share|edit|link|permalink|save|expand|collapse|close|menu)(?:\s(?:this|the|a|link|url|section|page|code|anchor|to|clipboard)){0,4}\s*$/i;
// A main part with fewer characters is taken for a wrong mark, and the whole page is used.
const ENOUGH_CHARACTERS = 200;
// Tables inside tables. Deeper ones are read as if they were not there.
const MAX_OPEN_TABLES = 10;

interface PlacedBlock {
  block: Block;
  isInMain: boolean;
}

export function readHtml(html: string): ReadBlocks {
  const reader = new PageReader();
  for (const piece of htmlPieces(html)) {
    reader.take(piece);
  }
  return reader.finished();
}

class PageReader {
  readonly #placed: PlacedBlock[] = [];
  #documentTitle = '';
  #isInTitle = false;
  #hidden: HiddenPart | null = null;
  // How many of each tag were opened and not closed.
  readonly #openTags = new Map<string, number>();
  #mainDepth = 0;
  #preDepth = 0;
  // <code> tags that are open inside <pre>.
  #codeDepth = 0;
  #pictures: { isInMain: boolean }[] = [];
  #formulas: { isInMain: boolean }[] = [];
  #cutTableCount = 0;

  // The words since the last block ended, and what they are.
  readonly #words = new RunningText();
  #heading: { level: number; anchor?: string } | null = null;
  // The words of a link or button inside a heading, until it is known whether they belong to it.
  #headingPart: { words: RunningText; isButton: boolean } | null = null;
  // What a button in the heading does, in case the heading has no other words.
  #headingCommand = '';
  #shift: Shift | null = null;
  // '• ', or the number of a step.
  #itemMark: string | null = null;
  // The open lists: the next number of a numbered one, null for one with bullets.
  #lists: (number | null)[] = [];
  // The name of the last section or link target, for a heading that has none itself.
  #sectionAnchor: string | undefined;
  // The tables that are open, the innermost last.
  readonly #tables: PageTable[] = [];
  // How many more are open inside the last of them than are followed.
  #tooDeepTables = 0;

  take(piece: HtmlPiece): void {
    if (this.#hidden !== null) {
      const state = this.#hidden.take(piece);
      if (state !== 'inside') {
        this.#hidden = null;
      }
      if (state !== 'ended before') {
        return;
      }
    }
    if (piece.kind === 'text') {
      if (this.#isInTitle) {
        this.#documentTitle ||= piece.text;
      } else {
        this.#say(piece.text);
      }
    } else if (piece.kind === 'open') {
      this.#open(piece);
    } else {
      this.#close(piece.tag);
    }
  }

  #say(text: string): void {
    const words = this.#headingPart?.words ?? this.#words;
    if (this.#shift !== null) {
      words.addShifted(this.#shift, text);
    } else {
      words.add(text);
    }
  }

  #open(piece: Extract<HtmlPiece, { kind: 'open' }>): void {
    const { tag, attributes } = piece;
    const isLeftOut = this.#isLeftOut(tag, attributes);
    if (PICTURES.has(tag)) {
      this.#pictures.push({ isInMain: this.#mainDepth > 0 });
    } else if (tag === 'math') {
      this.#formulas.push({ isInMain: this.#mainDepth > 0 });
    }
    if (isLeftOut) {
      const isInSentence = INLINE.has(tag) || ['svg', 'math', 'button'].includes(tag);
      if (!isInSentence) {
        this.#endBlock();
      } else if (this.#preDepth === 0) {
        this.#say(' ');
      }
      const hasNoContent = NO_CLOSING_TAG.has(tag) || (piece.closesItself && (tag === 'svg' || tag === 'math'));
      this.#hidden = hasNoContent ? null : new HiddenPart(tag, INLINE, this.#openTags);
      return;
    }
    if (!NO_CLOSING_TAG.has(tag)) {
      this.#openTags.set(tag, (this.#openTags.get(tag) ?? 0) + 1);
    }
    if (tag === 'title') {
      this.#isInTitle = true;
    } else if (tag === 'br') {
      // Outside code every run of blanks becomes one space later.
      this.#say('\n');
    } else if (INLINE.has(tag) || tag === 'button') {
      this.#openInline(tag);
    } else if (this.#preDepth > 0 && tag !== 'pre') {
      this.#endCodeLine();
    } else {
      this.#endBlock();
      this.#openBlock(tag, attributes);
    }
  }

  #isLeftOut(tag: string, attributes: Map<string, string>): boolean {
    // Some sites make a name in their sample code a button that explains it, and the heading of
    // a part that folds out is a button too.
    const isPartOfText = tag === 'button' && (this.#codeDepth > 0 || this.#heading !== null);
    // Some sites put the footer of the whole page into its main part, so a footer never counts,
    // except the one of a quotation, which says whose words they are.
    const isPageFooter = tag === 'footer' && (this.#openTags.get('blockquote') ?? 0) === 0;
    return (ALWAYS_LEFT_OUT.has(tag) && !isPartOfText) || isPageFooter || isHidden(attributes)
      // A heading that only screen readers get still says what the part under it is about.
      || (!HEADING.test(tag) && HIDING_CLASS.test(attributes.get('class') ?? ''));
  }

  #openInline(tag: string): void {
    if (tag === 'code' && this.#preDepth > 0) {
      this.#codeDepth += 1;
    } else if ((tag === 'a' || tag === 'button') && this.#heading !== null) {
      this.#endHeadingPart();
      this.#headingPart = { words: new RunningText(), isButton: tag === 'button' };
    } else if (tag === 'sup' || tag === 'sub') {
      this.#shift = tag === 'sup' ? 'raised' : 'lowered';
    }
  }

  #closeInline(tag: string): void {
    if (tag === 'code') {
      this.#codeDepth = Math.max(0, this.#codeDepth - 1);
    } else if (tag === 'a' || tag === 'button') {
      this.#endHeadingPart();
    } else if (tag === 'sup' || tag === 'sub') {
      this.#shift = null;
    }
  }

  #endHeadingPart(): void {
    const text = this.#headingPart?.words.take() ?? '';
    const isCommand = this.#headingPart?.isButton === true && BUTTON_COMMAND.test(text);
    this.#headingPart = null;
    if (isCommand) {
      this.#headingCommand = text;
    } else if (!HEADING_LINK.test(text)) {
      this.#words.add(text);
    }
  }

  #openBlock(tag: string, attributes: Map<string, string>): void {
    const headingLevel = HEADING.exec(tag)?.[1];
    if (headingLevel !== undefined) {
      this.#heading = { level: Number(headingLevel), anchor: attributes.get('id') || this.#sectionAnchor };
      this.#sectionAnchor = undefined;
    } else if (tag === 'ul' || tag === 'ol' || tag === 'menu') {
      this.#lists.push(tag === 'ol' ? numberOf(attributes.get('start')) ?? 1 : null);
    } else if (tag === 'li') {
      this.#openItem(attributes);
    } else if (tag === 'pre') {
      this.#preDepth += 1;
    } else if (tag === 'main' || tag === 'article') {
      this.#mainDepth += 1;
    } else if (tag === 'section') {
      this.#sectionAnchor = attributes.get('id');
    } else if (tag === 'table') {
      if (this.#tables.length < MAX_OPEN_TABLES) {
        this.#tables.push(new PageTable());
      } else {
        this.#tooDeepTables += 1;
      }
    } else if (tag === 'tr') {
      this.#tables.at(-1)?.startRow();
    } else if (tag === 'td' || tag === 'th') {
      this.#itemMark = null;
      this.#tables.at(-1)?.startCell(spanOf(attributes.get('colspan')), spanOf(attributes.get('rowspan')), tag === 'th');
    }
  }

  #openItem(attributes: Map<string, string>): void {
    const next = this.#lists.at(-1) ?? null;
    if (next === null) {
      this.#itemMark = '• ';
      return;
    }
    const number = numberOf(attributes.get('value')) ?? next;
    this.#itemMark = `${number}. `;
    this.#lists[this.#lists.length - 1] = number + 1;
  }

  #close(tag: string): void {
    this.#openTags.set(tag, Math.max(0, (this.#openTags.get(tag) ?? 0) - 1));
    if (tag === 'title') {
      this.#isInTitle = false;
      return;
    }
    if (INLINE.has(tag) || tag === 'button') {
      this.#closeInline(tag);
      return;
    }
    if (this.#preDepth > 0 && tag !== 'pre') {
      this.#endCodeLine();
      return;
    }
    this.#endBlock();
    if (tag === 'pre') {
      this.#preDepth = Math.max(0, this.#preDepth - 1);
      this.#codeDepth = 0;
    } else if (tag === 'li') {
      this.#itemMark = null;
    } else if (tag === 'ul' || tag === 'ol' || tag === 'menu') {
      this.#lists.pop();
      this.#itemMark = null;
    } else if (tag === 'main' || tag === 'article') {
      this.#mainDepth = Math.max(0, this.#mainDepth - 1);
    } else if (tag === 'td' || tag === 'th') {
      this.#itemMark = null;
      this.#tables.at(-1)?.endCell();
    } else if (tag === 'table' && this.#tooDeepTables > 0) {
      this.#tooDeepTables -= 1;
    } else if (tag === 'table') {
      this.#endTable();
    }
  }

  // Some sites put each line of code into a tag of its own instead of ending it.
  #endCodeLine(): void {
    if (!this.#words.isAtLineStart) {
      this.#words.add('\n');
    }
  }

  // The words so far become a heading or a block.
  #endBlock(): void {
    this.#endHeadingPart();
    this.#shift = null;
    const words = this.#words.take();
    if (this.#preDepth > 0) {
      this.#add({ kind: 'code', text: words.replace(/^\n+/, '').trimEnd() });
      return;
    }
    const heading = this.#heading;
    this.#heading = null;
    const sentence = tidyBlanks(words);
    const command = tidyBlanks(this.#headingCommand);
    this.#headingCommand = '';
    if (heading !== null) {
      this.#add({ kind: 'heading', level: heading.level, text: sentence || command, anchor: heading.anchor });
    } else if (sentence !== '') {
      this.#add(this.#itemMark !== null ? { kind: 'list', text: `${this.#itemMark}${sentence}` } : { kind: 'text', text: sentence });
      // A second paragraph of the same step has no number of its own.
      this.#itemMark = this.#itemMark === null ? null : '• ';
    }
  }

  #endTable(): void {
    const table = this.#tables.pop();
    if (table === undefined) {
      return;
    }
    const { blocks, isCut } = table.finished();
    this.#cutTableCount += isCut ? 1 : 0;
    for (const block of blocks) {
      this.#add(block);
    }
  }

  #add(block: Block): void {
    if (block.kind !== 'table' && block.text === '') {
      return;
    }
    const isInCell = this.#tables.at(-1)?.addToCell(block) ?? false;
    if (!isInCell) {
      this.#placed.push({ block, isInMain: this.#mainDepth > 0 });
    }
  }

  finished(): ReadBlocks {
    this.#endBlock();
    while (this.#tables.length > 0) {
      this.#endTable();
    }
    const main = this.#placed.filter((placed) => placed.isInMain);
    const mainCharacters = main.reduce((sum, { block }) => sum + (block.kind === 'table' || block.kind === 'heading' ? 0 : block.text.length), 0);
    const usesMain = mainCharacters >= ENOUGH_CHARACTERS;
    const { blocks, repeatCount } = withoutRepeats((usesMain ? main : this.#placed).map((placed) => placed.block));
    const countUsed = (things: { isInMain: boolean }[]): number => things.filter((thing) => !usesMain || thing.isInMain).length;
    const firstHeading = blocks.find((block) => block.kind === 'heading' && block.level === 1 && block.text !== '');
    const title = tidyBlanks(this.#documentTitle) || (firstHeading?.kind === 'heading' ? firstHeading.text : '');
    const gaps: MaterialGap[] = [
      ...leftOutGap(countUsed(this.#pictures), 'picture or video', 'pictures or videos', 'pictures_left_out'),
      ...leftOutGap(countUsed(this.#formulas), 'formula', 'formulas', 'formulas_left_out'),
      ...leftOutGap(repeatCount, 'passage', 'passages', 'repeats_left_out', 'the page holds the same words twice'),
      ...cutTablesGap(this.#cutTableCount),
    ];
    return { title: title === '' ? null : title, blocks, gaps };
  }
}

const LONG_REPEAT = 200;
const MANY_REPEATS = 3;

// Many pages hold the same words twice, for wide and for narrow screens. Under one heading, a long
// text or several different ones in a row that were there before say nothing new. A short one can:
// the same 'Yes' may answer two questions, so it stays.
function withoutRepeats(blocks: Block[]): { blocks: Block[]; repeatCount: number } {
  const kept: Block[] = [];
  let repeatCount = 0;
  let seen = new Set<string>();
  // The blocks right before this one that were all there before.
  let run = new Set<string>();
  let runStart = 0;
  const endRun = (): void => {
    if (run.size >= MANY_REPEATS) {
      repeatCount += kept.length - runStart;
      kept.length = runStart;
    }
    run = new Set();
    runStart = kept.length;
  };
  for (const block of blocks) {
    if (block.kind === 'heading') {
      endRun();
      seen = new Set();
      kept.push(block);
      runStart = kept.length;
      continue;
    }
    const content = JSON.stringify(block);
    if (!seen.has(content)) {
      endRun();
      seen.add(content);
      kept.push(block);
      runStart = kept.length;
    } else if (content.length >= LONG_REPEAT) {
      repeatCount += 1;
    } else {
      run.add(content);
      kept.push(block);
    }
  }
  endRun();
  return { blocks: kept, repeatCount };
}

function isHidden(attributes: Map<string, string>): boolean {
  return attributes.has('hidden') || attributes.get('aria-hidden')?.trim().toLowerCase() === 'true' || HIDING_STYLE.test(attributes.get('style') ?? '');
}

function spanOf(value: string | undefined): number {
  const span = Number.parseInt(value ?? '', 10);
  return Number.isFinite(span) ? Math.min(Math.max(span, 1), 1_000) : 1;
}

function numberOf(value: string | undefined): number | undefined {
  return value !== undefined && /^\s{0,5}\d{1,9}\s{0,5}$/.test(value) ? Number(value) : undefined;
}

// The encoding that the site names, as in 'text/plain; charset=iso-8859-1'.
export function siteCharset(contentType: string): string | undefined {
  return /charset\s{0,5}=\s{0,5}["']?([\w-]{1,40})/i.exec(contentType)?.[1];
}

// The same, or else the one that a page names near its top, as in <meta charset="iso-8859-1">.
export function pageCharset(bytes: Uint8Array, contentType: string): string | undefined {
  const top = Buffer.from(bytes.subarray(0, 4_096)).toString('latin1');
  return siteCharset(contentType) ?? /<meta[^<>]{0,300}charset\s{0,5}=\s{0,5}["']?([\w-]{1,40})/i.exec(top)?.[1];
}
