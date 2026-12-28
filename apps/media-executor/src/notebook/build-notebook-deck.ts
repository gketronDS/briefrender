// A saved notebook -> a deck, in memory. Each text and each output becomes a part of its own (a
// "unit"). Texts and printed outputs are kept as text and drawn when the video is made; only a
// chart keeps a picture, because the picture is all the notebook has of it.
//
// The brand is written into the deck, so its look can be changed there, as for a brief.
import { basename, extname } from 'node:path';
import { parseDeck } from '../../../../packages/contracts/src/deck.ts';
import type { AssetRef, Deck, EvidenceSpan, VisualElement } from '../../../../packages/contracts/src/deck.ts';
import { MAX_CODE_COLUMNS, MAX_CODE_LINES } from '../../../../packages/contracts/src/brief.ts';
import { describeCharacter } from '../../../../packages/contracts/src/printable-text.ts';
import type { SourceGap } from '../../../../packages/contracts/src/source-gaps.ts';
import { clippedToRoom, pagesOfText } from '../../../../packages/render/src/slide/document-text.ts';
import { CODE_STYLE, faceOf, layOutSlide, layOutText, roomFor, TEXT_STYLES } from '../../../../packages/render/src/slide/layout.ts';
import type { PlacedElement } from '../../../../packages/render/src/slide/layout.ts';
import { undrawableCharacters } from '../../../../packages/render/src/slide/text-fit.ts';
import type { FontFace } from '../../../../packages/render/src/slide/text-fit.ts';
import { DEFAULT_BRAND } from '../brief-deck/brand.ts';
import { elementOf } from '../brief-deck/make-deck.ts';
import { DeckReadError } from '../errors.ts';
import { assetRefFor, sha256Hex } from '../pptx/assets.ts';
import { chartLabels, withoutLongValues } from './code-context.ts';
import { markdownSections } from './markdown-text.ts';
import { cellContent } from './output-content.ts';
import { readNotebook } from './read-notebook.ts';
import type { CodeCell, MarkdownCell } from './read-notebook.ts';
import { runOrderGaps } from './run-order.ts';

export interface NotebookPicture {
  ref: AssetRef;
  png: Uint8Array;
}

export interface NotebookDeck {
  deck: Deck;
  // The files to write beside deck.json, each once.
  pictures: NotebookPicture[];
}

const MAX_PARTS = 200;
const MAX_GAPS = 5_000;
const MAX_TEXT_CHARACTERS = 5_000_000;
const FONT_FAMILY = DEFAULT_BRAND.fontFamily;
const BODY_FACE = faceOf(TEXT_STYLES.body, FONT_FAMILY);
const HEADING_FACE = faceOf(TEXT_STYLES.heading, FONT_FAMILY);
const CODE_FACE = faceOf(CODE_STYLE, FONT_FAMILY);

// One part before it has its number.
interface Part {
  elements: (partNumber: number) => VisualElement[];
  picture: AssetRef | null;
  textContext: string;
  notes: string;
}

export function buildNotebookDeck(bytes: Uint8Array, filename: string): NotebookDeck {
  const cells = readNotebook(bytes);
  const codeCells = cells.filter((cell) => cell.kind === 'code' && cell.source.trim() !== '');
  if (codeCells.length > 0 && codeCells.every((cell) => cell.kind === 'code' && cell.outputs.length === 0)) {
    throw new DeckReadError('notebook_not_run', 'the notebook has code but no saved results; open it, run all its cells, save it, and use the saved file');
  }

  const orderGaps = new Map(runOrderGaps(cells).map((gap) => [gap.place, gap]));
  const builder = new PartsBuilder(basename(filename, extname(filename)));
  for (const cell of cells) {
    if (cell.kind === 'markdown') {
      builder.addMarkdown(cell);
    } else if (cell.kind === 'code') {
      builder.addOutputs(cell, orderGaps.get(`cell ${cell.number}`));
    } else {
      builder.addGap(cell.number, 'raw_cell_left_out', `cell ${cell.number} is neither text nor code, so it was left out`);
    }
    if (builder.parts.length > MAX_PARTS) {
      throw new DeckReadError('too_large', `the notebook makes more than ${MAX_PARTS} parts; remove some cells or shorten its texts`);
    }
  }
  builder.nameUnusedHeading();
  if (builder.parts.length === 0) {
    const firstReason = builder.gaps[0] === undefined ? '' : ` (${builder.gaps[0].reason})`;
    throw new DeckReadError('nothing_to_show', `the notebook has no text, chart or printed result that a video could show${firstReason}`);
  }

  const sha256 = sha256Hex(bytes);
  const partElements = builder.parts.map((part, index) => part.elements(index + 1));
  const deck = parseDeck({
    id: `deck_${sha256.slice(0, 16)}`,
    // Left out when there are none, as for a slide deck with nothing skipped.
    source: { format: 'ipynb', filename, sha256, ...(builder.gaps.length > 0 ? { gaps: builder.gaps } : {}) },
    brand: { name: DEFAULT_BRAND.name, colors: { ...DEFAULT_BRAND.colors }, font_family: FONT_FAMILY, logo: null },
    units: builder.parts.map((part, index) => ({
      id: `unit_${index + 1}`,
      index: index + 1,
      kind: 'cell',
      background: part.picture,
      element_ids: (partElements[index] ?? []).map((element) => element.id),
      text_context: part.textContext,
      speaker_notes: part.notes,
    })),
    elements: Object.fromEntries(partElements.flat().map((element) => [element.id, element])),
  });
  return { deck, pictures: [...builder.pictures.values()] };
}

// Goes down the notebook once, remembering the heading that the next part stands under.
class PartsBuilder {
  readonly parts: Part[] = [];
  readonly gaps: SourceGap[] = [];
  readonly pictures = new Map<string, NotebookPicture>();
  readonly #name: string;
  #heading: string;
  // The cell of the current heading, until something is shown under it.
  #unusedHeadingCell: number | null = null;

  constructor(notebookName: string) {
    // Until the first heading, parts stand under the file's name.
    const name = drawableText(notebookName, HEADING_FACE);
    this.#name = 'text' in name && name.text !== '' ? clippedToRoom(name.text, roomFor('heading', FONT_FAMILY)) : 'Notebook';
    this.#heading = this.#name;
  }

  addGap(cellNumber: number, code: string, reason: string): void {
    this.#addGaps([{ place: `cell ${cellNumber}`, code, reason }]);
  }

  #addGaps(gaps: SourceGap[]): void {
    if (this.gaps.length + gaps.length > MAX_GAPS) {
      throw new DeckReadError('too_large', `the notebook has more than ${MAX_GAPS} things that cannot be shown`);
    }
    this.gaps.push(...gaps);
  }

  nameUnusedHeading(): void {
    if (this.#unusedHeadingCell !== null) {
      this.addGap(this.#unusedHeadingCell, 'heading_left_out', `a heading in cell ${this.#unusedHeadingCell} has nothing under it that can be shown, so it was left out`);
      this.#unusedHeadingCell = null;
    }
  }

  addMarkdown(cell: MarkdownCell): void {
    if (cell.source.length > MAX_TEXT_CHARACTERS) {
      throw new DeckReadError('too_large', `the text of cell ${cell.number} is too long; shorten it`);
    }
    for (const section of markdownSections(cell.source)) {
      if (section.pictureCount > 0) {
        this.addGap(cell.number, 'picture_left_out', `a picture in the text of cell ${cell.number} was left out`);
      }
      if (section.heading !== null) {
        this.#addHeading(section.heading, section.level, cell.number);
      }
      this.#addParagraphs(section.paragraphs, cell.number);
    }
  }

  #addHeading(heading: string, level: number, cellNumber: number): void {
    const text = this.#drawable(heading, HEADING_FACE, cellNumber);
    if (text === '') {
      return;
    }
    this.nameUnusedHeading();
    if (text === null) {
      // What follows does not belong to the heading before this one.
      this.#heading = this.#name;
      return;
    }
    // Only the notebook's own title gets a part of its own; another heading stands above what
    // follows it.
    if (this.parts.length === 0 && level === 1) {
      const title = clippedToRoom(text, roomFor('title', FONT_FAMILY));
      this.#addDrawn(layOutSlide({ kind: 'title', heading: title }, undefined, FONT_FAMILY, []), { cell: cellNumber }, '');
    } else {
      this.#unusedHeadingCell = cellNumber;
    }
    this.#heading = clippedToRoom(text, roomFor('heading', FONT_FAMILY));
  }

  #addParagraphs(paragraphs: string[], cellNumber: number): void {
    const text = this.#drawable(paragraphs.join('\n'), BODY_FACE, cellNumber) ?? '';
    const lines = text.split('\n').filter((line) => line.trim() !== '');
    // One more than is allowed, so that the notebook is refused and not quietly cut.
    for (const page of pagesOfText(lines, roomFor('body', FONT_FAMILY), MAX_PARTS + 1)) {
      this.#addDrawn(layOutText(this.#heading, page), { cell: cellNumber }, '');
    }
  }

  addOutputs(cell: CodeCell, orderGap: SourceGap | undefined): void {
    if (orderGap !== undefined) {
      this.#addGaps([orderGap]);
    }
    const { items, gaps, pictureCount } = cellContent(cell);
    this.#addGaps(gaps);
    const sourceRef = { cell: cell.number, run: cell.runNumber };
    // The planner sees these notes beside the output, so that it does not state an old result as
    // a sure one, and knows what a bare number stands for.
    const warning = orderGap === undefined ? '' : `Take care: ${orderGap.reason}. `;
    const code = withoutLongValues(cell.source.trim());
    const notes = code === '' ? warning.trim() : `${warning}Code of cell ${cell.number}, for context only: ${code.slice(0, MAX_KEPT_CODE)}`;
    const labels = pictureCount === 0 ? [] : this.#labelsOfOnlyChart(cell.number, code, pictureCount);
    for (const item of items) {
      if (item.kind === 'picture') {
        this.#addPicture(item.png, sourceRef, labels, notes);
      } else {
        this.#addPrinted(item.text, sourceRef, notes);
      }
    }
  }

  // The code does not say which of several charts a title belongs to, and a title cited for the
  // wrong chart would be a false statement.
  #labelsOfOnlyChart(cellNumber: number, code: string, chartCount: number): string[] {
    const labels = chartLabels(code);
    if (chartCount > 1 && labels.length > 0) {
      this.addGap(cellNumber, 'chart_titles_unclear', `cell ${cellNumber} makes ${chartCount} charts, so nobody can tell which title belongs to which; narration cannot cite them`);
      return [];
    }
    return labels;
  }

  #addPrinted(text: string, sourceRef: SourceRef, notes: string): void {
    const drawable = this.#drawable(text, CODE_FACE, sourceRef.cell) ?? '';
    const shown = shortenedOutput(drawable);
    if (shown.trim() === '') {
      return;
    }
    if (shown !== drawable) {
      this.addGap(sourceRef.cell, 'output_shortened', `an output of cell ${sourceRef.cell} is larger than a slide, so only its start is shown`);
    }
    this.#addDrawn(layOutSlide({ kind: 'code', heading: this.#heading, code: { text: shown, fact_ids: [] } }, undefined, FONT_FAMILY, []), sourceRef, notes);
  }

  #addPicture(png: Uint8Array, sourceRef: SourceRef, labels: string[], notes: string): void {
    this.#unusedHeadingCell = null;
    const ref = assetRefFor(png, 'image/png');
    this.pictures.set(ref.sha256, { ref, png });
    this.parts.push({
      picture: ref,
      textContext: this.#heading,
      notes,
      elements: (partNumber) => [chartElement(`el_${partNumber}_1`, ref, sourceRef, labels)],
    });
  }

  // The last element is what the part is about; one above it is only its heading.
  #addDrawn(placed: PlacedElement[], sourceRef: SourceRef, notes: string): void {
    this.#unusedHeadingCell = null;
    this.parts.push({
      picture: null,
      // Worked out from the elements whenever the deck is read.
      textContext: '',
      notes,
      elements: (partNumber) =>
        placed.map((element, index) => ({
          ...elementOf(element, partNumber, index),
          source_ref: { ...sourceRef },
          ...(index === placed.length - 1 ? { citable: true } : {}),
        })),
    });
  }

  // The text as the font can draw it, or null when a part of what it says cannot be drawn. What
  // is lost on the way is named.
  #drawable(text: string, face: FontFace, cellNumber: number): string | null {
    const drawable = drawableText(text, face);
    if ('missing' in drawable) {
      const examples = drawable.missing.slice(0, 3).map(describeCharacter).join(', ');
      this.addGap(cellNumber, 'text_not_drawable', `a text in cell ${cellNumber} was left out, because it holds a sign that the video cannot show: ${examples}`);
      return null;
    }
    const isNamed = this.gaps.at(-1)?.code === 'emoji_left_out' && this.gaps.at(-1)?.place === `cell ${cellNumber}`;
    if (drawable.lostEmoji && !isNamed) {
      this.addGap(cellNumber, 'emoji_left_out', `the emoji in cell ${cellNumber} were left out, because the video cannot show them`);
    }
    return drawable.text;
  }
}

interface SourceRef {
  cell: number;
  run?: number | null;
}

const MAX_KEPT_CODE = 1_000;

// A chart's picture holds no words that can be read, so its evidence is the title and labels that
// the code sets. The code itself is not evidence: it says what was asked for, not what came out.
function chartElement(id: string, picture: AssetRef, sourceRef: SourceRef, labels: string[]): VisualElement {
  const locator = { cell: sourceRef.cell };
  const evidence: EvidenceSpan[] = labels.map((label, index) => ({ id: `${id}:chart_label:${index}`, kind: 'chart_label', text: label, locator }));
  return {
    id,
    kind: 'image',
    bbox: { x: 0, y: 0, w: 1, h: 1 },
    z_order: 0,
    source_ref: { ...sourceRef },
    content_hash: picture.sha256,
    raster: picture,
    text: null,
    table: null,
    native_chart: null,
    analysis: null,
    evidence,
    featurability: null,
  };
}

// The font has no emoji. Those that people use to say something become words or plain signs.
const SIGNS_WITH_MEANING = new Map([
  ...[...'✅☑✔✓'].map((sign) => [sign, '(yes)'] as const),
  ...[...'❌❎✗✘'].map((sign) => [sign, '(no)'] as const),
  ['⚠', '(warning)'],
  ['✖', '×'], ['➕', '+'], ['➖', '−'], ['➗', '÷'],
  ['⬆', '↑'], ['⬇', '↓'], ['➡', '→'], ['⬅', '←'],
]);
const SIGN_WITH_MEANING = new RegExp(`[${[...SIGNS_WITH_MEANING.keys()].join('')}]`, 'gu');
const EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}]/gu;
const DRAWABLE_PICTOGRAPHS = new Set(['©', '®', '™', '↔', '↕']);
// Signs that only change or join emoji, and other invisible ones.
const INVISIBLE = /[\p{Emoji_Modifier}\p{Cf}\ufe0e\ufe0f\u20e3]/gu;
const CONTROL = /[^\P{Cc}\n]/gu;
const WIDE_SPACE = /[\t\u00a0\u2000-\u200a\u202f\u3000]/g;

// Any other character that is missing is part of what the text says, so the text cannot be shown
// without it.
function drawableText(text: string, face: FontFace): { text: string; lostEmoji: boolean } | { missing: string[] } {
  const spaced = text.replace(WIDE_SPACE, ' ').replace(CONTROL, '').replace(INVISIBLE, '');
  const worded = spaced.replace(SIGN_WITH_MEANING, (sign) => SIGNS_WITH_MEANING.get(sign) ?? sign);
  const plain = worded.replace(EMOJI, (sign) => (DRAWABLE_PICTOGRAPHS.has(sign) ? sign : ''));
  const lostEmoji = plain !== worded;
  // Two spaces are left where an emoji stood between words. Output keeps its columns.
  const tidied = !lostEmoji ? plain : face === CODE_FACE ? plain.split('\n').map((line) => line.trimEnd()).join('\n') : plain.replace(/ {2,}/g, ' ').replace(/^ | $/gm, '');
  const missing = undrawableCharacters(tidied, face);
  return missing.length > 0 ? { missing } : { text: tidied, lostEmoji };
}

// At most as many lines and columns as the code box holds. A line is cut after a word, so that
// no number loses its last digits; the cut is shown.
function shortenedOutput(text: string): string {
  const lines = text.split('\n').map(shortenedLine);
  if (lines.length <= MAX_CODE_LINES) {
    return lines.join('\n');
  }
  const kept = lines.slice(0, MAX_CODE_LINES - 1);
  return [...kept, `… ${lines.length - kept.length} more lines`].join('\n');
}

function shortenedLine(line: string): string {
  const characters = [...line];
  if (characters.length <= MAX_CODE_COLUMNS) {
    return line;
  }
  const start = characters.slice(0, MAX_CODE_COLUMNS - 1).join('');
  const isAtWordEnd = characters[MAX_CODE_COLUMNS - 1] === ' ';
  const lastSpace = start.trimEnd().lastIndexOf(' ');
  const wholeWords = isAtWordEnd || lastSpace <= 0 ? start : start.slice(0, lastSpace);
  return `${wholeWords.trimEnd()}…`;
}
