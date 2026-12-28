// Follows a part of a page that is left out, such as a menu or a hidden paragraph, to its end. HTML
// lets some tags stay open, so '<p hidden>Secret<p>Shown' must end the hidden part at the second
// tag; otherwise the rest of the page would be lost with it.
import type { HtmlPiece } from './html-pieces.ts';

// The tags that end an open <p>.
const ENDS_PARAGRAPH: ReadonlySet<string> = new Set([
  'address', 'article', 'aside', 'blockquote', 'details', 'div', 'dl', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'header', 'hr', 'main', 'menu', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul',
]);

// Nothing outside these can end them.
const CLOSED_ONLY_BY_ITSELF: ReadonlySet<string> = new Set(['template', 'select', 'object']);

interface EndsByItself {
  // The opening tags that end it, unless they stand in a list or table of its own.
  before: ReadonlySet<string>;
  // Such a list or table.
  unlessIn: readonly string[];
  // The closing tags of what can hold it.
  parents: ReadonlySet<string>;
}

const TABLE_PARTS = ['tr', 'tbody', 'thead', 'tfoot'];
const ENDS_BY_ITSELF: ReadonlyMap<string, EndsByItself> = new Map([
  ['p', { before: ENDS_PARAGRAPH, unlessIn: [], parents: new Set([...ENDS_PARAGRAPH, 'li', 'td', 'th', 'dd', 'dt', 'body', ...TABLE_PARTS]) }],
  ['li', { before: new Set(['li']), unlessIn: ['ul', 'ol', 'menu'], parents: new Set(['ul', 'ol', 'menu', 'body']) }],
  ['dt', { before: new Set(['dt', 'dd']), unlessIn: ['dl'], parents: new Set(['dl', 'body']) }],
  ['dd', { before: new Set(['dt', 'dd']), unlessIn: ['dl'], parents: new Set(['dl', 'body']) }],
  ['td', { before: new Set(['td', 'th', ...TABLE_PARTS]), unlessIn: ['table'], parents: new Set(['table', ...TABLE_PARTS]) }],
  ['th', { before: new Set(['td', 'th', ...TABLE_PARTS]), unlessIn: ['table'], parents: new Set(['table', ...TABLE_PARTS]) }],
  ['tr', { before: new Set(TABLE_PARTS), unlessIn: ['table'], parents: new Set(['table', 'tbody', 'thead', 'tfoot']) }],
]);

export class HiddenPart {
  readonly #tag: string;
  // How many of each tag are open, the part's own included.
  readonly #open = new Map<string, number>();

  readonly #inlineTags: ReadonlySet<string>;
  readonly #openAround: ReadonlyMap<string, number>;

  // `openAround` counts the tags that were open when the part began.
  constructor(tag: string, inlineTags: ReadonlySet<string>, openAround: ReadonlyMap<string, number>) {
    this.#tag = tag;
    this.#inlineTags = inlineTags;
    this.#openAround = openAround;
    this.#open.set(tag, 1);
  }

  // 'ended before': the piece no longer belongs to the hidden part.
  take(piece: HtmlPiece): 'inside' | 'ended' | 'ended before' {
    if (piece.kind === 'text') {
      return 'inside';
    }
    const { tag } = piece;
    const rule = ENDS_BY_ITSELF.get(this.#tag);
    if (piece.kind === 'open') {
      const isInOwnList = rule?.unlessIn.some((holder) => this.#count(holder) > 0) ?? false;
      if (rule?.before.has(tag) && !isInOwnList) {
        return 'ended before';
      }
      if (!piece.closesItself || !['svg', 'math'].includes(tag)) {
        this.#open.set(tag, this.#count(tag) + 1);
      }
      return 'inside';
    }
    const openCount = this.#count(tag);
    if (openCount === 0) {
      // It closes something that was open before the hidden part began.
      const closesParent = rule === undefined ? this.#closesAround(tag) : rule.parents.has(tag);
      return closesParent ? 'ended before' : 'inside';
    }
    this.#open.set(tag, openCount - 1);
    return tag === this.#tag && openCount === 1 ? 'ended' : 'inside';
  }

  // '<section><div hidden>x</section>' ends the hidden part although its own tag stays open.
  #closesAround(tag: string): boolean {
    if (CLOSED_ONLY_BY_ITSELF.has(this.#tag)) {
      return false;
    }
    // Any other block has already ended an open <p>, which rarely has a closing tag.
    const isDrawing = this.#tag === 'svg' || this.#tag === 'math';
    const isEndedParagraph = tag === 'p' && !isDrawing && !this.#inlineTags.has(this.#tag);
    const isOnlyInline = this.#inlineTags.has(tag) && !isDrawing;
    return !isOnlyInline && !isEndedParagraph && (this.#openAround.get(tag) ?? 0) > 0;
  }

  #count(tag: string): number {
    return this.#open.get(tag) ?? 0;
  }
}
