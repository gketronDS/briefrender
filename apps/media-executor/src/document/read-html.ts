// A web page -> blocks: the words a reader came for, without the menus around them. No script is
// run, no style is applied and nothing else is fetched. Text that the page itself hides is left
// out, because a person who opens the page would never see it.
import { leftOutGap } from './blocks.ts';
import type { Block, ReadBlocks } from './blocks.ts';
import { htmlPieces } from './html-pieces.ts';
import type { HtmlPiece } from './html-pieces.ts';
import { TableGrid } from './table-grid.ts';

// Never part of what a page says.
const ALWAYS_LEFT_OUT: ReadonlySet<string> = new Set([
  'script', 'style', 'noscript', 'template', 'textarea', 'select', 'button', 'svg', 'math', 'iframe', 'object', 'canvas', 'dialog', 'nav', 'xmp', 'noembed', 'noframes',
]);
// Menus and notices outside the main part; inside it they can belong to the text.
const LEFT_OUT_AROUND: ReadonlySet<string> = new Set(['header', 'footer', 'aside', 'form']);
const NO_CLOSING_TAG: ReadonlySet<string> = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
// Tags inside a sentence. Any other tag ends the paragraph.
const INLINE: ReadonlySet<string> = new Set([
  'a', 'abbr', 'b', 'bdi', 'bdo', 'cite', 'code', 'data', 'del', 'dfn', 'em', 'font', 'i', 'ins', 'kbd', 'label', 'mark', 'q', 's', 'samp', 'small', 'span',
  'strong', 'sub', 'sup', 'time', 'tt', 'u', 'var', 'wbr', 'img', 'picture', 'source',
]);
const PICTURES: ReadonlySet<string> = new Set(['img', 'svg', 'canvas', 'video', 'object']);
const HEADING = /^h([1-6])$/;
const HIDING_STYLE = /(?:display\s{0,5}:\s{0,5}none|visibility\s{0,5}:\s{0,5}hidden)/i;
// A main part with fewer characters is taken for a wrong mark, and the whole page is used.
const ENOUGH_CHARACTERS = 200;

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
  // The tag whose content is being left out, and how many of the same tag are open inside it.
  #skipped: { tag: string; depth: number } | null = null;
  #mainDepth = 0;
  #preDepth = 0;
  // <code> tags that are open inside <pre>.
  #codeDepth = 0;
  #pictures: { isInMain: boolean }[] = [];

  // The words since the last block ended, and what they are.
  #words = '';
  #heading: { level: number; anchor?: string } | null = null;
  #isListItem = false;
  // The name of the last section or link target, for a heading that has none itself.
  #sectionAnchor: string | undefined;
  #table: TableGrid | null = null;
  #cell: { columnSpan: number; rowSpan: number } | null = null;

  take(piece: HtmlPiece): void {
    if (piece.kind === 'open' && PICTURES.has(piece.tag) && this.#skipped === null) {
      this.#pictures.push({ isInMain: this.#mainDepth > 0 });
    }
    if (this.#skipped !== null) {
      this.#takeSkipped(this.#skipped, piece);
    } else if (piece.kind === 'text') {
      if (this.#isInTitle) {
        this.#documentTitle ||= piece.text;
      } else {
        this.#words += piece.text;
      }
    } else if (piece.kind === 'open') {
      this.#open(piece.tag, piece.attributes);
    } else {
      this.#close(piece.tag);
    }
  }

  #takeSkipped(skipped: { tag: string; depth: number }, piece: HtmlPiece): void {
    if (piece.kind === 'text' || piece.tag !== skipped.tag) {
      return;
    }
    skipped.depth += piece.kind === 'open' ? 1 : -1;
    if (skipped.depth === 0) {
      this.#skipped = null;
    }
  }

  #open(tag: string, attributes: Map<string, string>): void {
    // Some sites make a name in their sample code a button that explains it.
    const isNameInCode = tag === 'button' && this.#codeDepth > 0;
    const isLeftOut = (ALWAYS_LEFT_OUT.has(tag) && !isNameInCode) || (this.#mainDepth === 0 && LEFT_OUT_AROUND.has(tag)) || isHidden(attributes);
    if (isLeftOut && !NO_CLOSING_TAG.has(tag)) {
      if (!INLINE.has(tag)) {
        this.#endBlock();
      }
      this.#skipped = { tag, depth: 1 };
      return;
    }
    if (tag === 'title') {
      this.#isInTitle = true;
      return;
    }
    if (tag === 'br') {
      // Outside code every run of blanks becomes one space later.
      this.#words += '\n';
      return;
    }
    if (INLINE.has(tag)) {
      this.#codeDepth += tag === 'code' && this.#preDepth > 0 ? 1 : 0;
      return;
    }
    if (this.#preDepth > 0 && tag !== 'pre') {
      this.#endCodeLine(tag);
      return;
    }
    // Inside a cell, a paragraph is only a space between words.
    if (this.#cell !== null && !['table', 'tr', 'td', 'th'].includes(tag)) {
      this.#words += ' ';
      return;
    }
    this.#endBlock();
    this.#openBlock(tag, attributes);
  }

  #openBlock(tag: string, attributes: Map<string, string>): void {
    const headingLevel = HEADING.exec(tag)?.[1];
    if (headingLevel !== undefined) {
      this.#heading = { level: Number(headingLevel), anchor: attributes.get('id') || this.#sectionAnchor };
      this.#sectionAnchor = undefined;
    } else if (tag === 'li') {
      this.#isListItem = true;
    } else if (tag === 'pre') {
      this.#preDepth += 1;
    } else if (tag === 'main' || tag === 'article') {
      this.#mainDepth += 1;
    } else if (tag === 'section') {
      this.#sectionAnchor = attributes.get('id');
    } else if (tag === 'table') {
      // A table inside another one: the outer one only arranged the page.
      this.#endTable();
      this.#table = new TableGrid();
    } else if (tag === 'tr') {
      this.#table?.startRow();
    } else if ((tag === 'td' || tag === 'th') && this.#table !== null) {
      this.#cell = { columnSpan: spanOf(attributes.get('colspan')), rowSpan: spanOf(attributes.get('rowspan')) };
    }
  }

  #close(tag: string): void {
    if (tag === 'title') {
      this.#isInTitle = false;
      return;
    }
    if (INLINE.has(tag)) {
      this.#codeDepth = tag === 'code' ? Math.max(0, this.#codeDepth - 1) : this.#codeDepth;
      return;
    }
    if (this.#preDepth > 0 && tag !== 'pre') {
      this.#endCodeLine(tag);
      return;
    }
    if (this.#cell !== null && !['table', 'tr', 'td', 'th'].includes(tag)) {
      this.#words += ' ';
      return;
    }
    this.#endBlock();
    if (tag === 'pre') {
      this.#preDepth = Math.max(0, this.#preDepth - 1);
      this.#codeDepth = 0;
    } else if (tag === 'li') {
      this.#isListItem = false;
    } else if (tag === 'main' || tag === 'article') {
      this.#mainDepth = Math.max(0, this.#mainDepth - 1);
    } else if (tag === 'table') {
      this.#endTable();
    }
  }

  // Some sites put each line of code into a tag of its own instead of ending it.
  #endCodeLine(tag: string): void {
    if (tag !== 'button' && this.#words !== '' && !this.#words.endsWith('\n')) {
      this.#words += '\n';
    }
  }

  // The words so far become a cell, a heading or a block.
  #endBlock(): void {
    const words = this.#words;
    this.#words = '';
    if (this.#cell !== null && this.#table !== null) {
      this.#table.addCell(tidied(words), this.#cell.columnSpan, this.#cell.rowSpan);
      this.#cell = null;
      return;
    }
    if (this.#preDepth > 0) {
      this.#add({ kind: 'code', text: words.replace(/^\n+/, '').trimEnd() });
      return;
    }
    const heading = this.#heading;
    this.#heading = null;
    if (heading !== null) {
      // Many sites put a sign after a heading that links to it.
      this.#add({ kind: 'heading', level: heading.level, text: tidied(words).replace(/\s?[#¶§]$/, ''), anchor: heading.anchor });
      return;
    }
    const sentence = tidied(words);
    if (sentence !== '') {
      this.#add(this.#isListItem ? { kind: 'list', text: `• ${sentence}` } : { kind: 'text', text: sentence });
    }
  }

  #endTable(): void {
    const table = this.#table;
    this.#table = null;
    this.#cell = null;
    const rows = table?.finished() ?? [];
    const isRealTable = rows.length >= 2 && (rows[0]?.length ?? 0) >= 2;
    if (isRealTable) {
      this.#add({ kind: 'table', rows });
      return;
    }
    for (const cell of rows.flat()) {
      if (cell !== '') {
        this.#add({ kind: 'text', text: cell });
      }
    }
  }

  #add(block: Block): void {
    if (block.kind === 'table' || block.text !== '') {
      this.#placed.push({ block, isInMain: this.#mainDepth > 0 });
    }
  }

  finished(): ReadBlocks {
    this.#endBlock();
    this.#endTable();
    const main = this.#placed.filter((placed) => placed.isInMain);
    const mainCharacters = main.reduce((sum, { block }) => sum + (block.kind === 'table' || block.kind === 'heading' ? 0 : block.text.length), 0);
    const usesMain = mainCharacters >= ENOUGH_CHARACTERS;
    const blocks = withoutRepeats((usesMain ? main : this.#placed).map((placed) => placed.block));
    const pictureCount = this.#pictures.filter((picture) => !usesMain || picture.isInMain).length;
    const firstHeading = blocks.find((block) => block.kind === 'heading' && block.level === 1 && block.text !== '');
    const title = tidied(this.#documentTitle) || (firstHeading?.kind === 'heading' ? firstHeading.text : '');
    return { title: title === '' ? null : title, blocks, gaps: leftOutGap(pictureCount, 'picture or video', 'pictures or videos', 'pictures_left_out') };
  }
}

// Many pages hold the same words twice, for wide and for narrow screens. Under one heading the
// second time says nothing new.
function withoutRepeats(blocks: Block[]): Block[] {
  let seen = new Set<string>();
  return blocks.filter((block) => {
    if (block.kind === 'heading') {
      seen = new Set();
      return true;
    }
    const content = JSON.stringify(block);
    const isRepeat = seen.has(content);
    seen.add(content);
    return !isRepeat;
  });
}

function isHidden(attributes: Map<string, string>): boolean {
  return attributes.has('hidden') || attributes.get('aria-hidden')?.trim().toLowerCase() === 'true' || HIDING_STYLE.test(attributes.get('style') ?? '');
}

function spanOf(value: string | undefined): number {
  const span = Number.parseInt(value ?? '', 10);
  return Number.isFinite(span) ? Math.min(Math.max(span, 1), 1_000) : 1;
}

function tidied(words: string): string {
  return words.split(/\s+/).filter((word) => word !== '').join(' ');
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
