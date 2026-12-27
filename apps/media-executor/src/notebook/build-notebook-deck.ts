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

  const orderGaps = runOrderGaps(cells);
  const builder = new PartsBuilder(basename(filename, extname(filename)));
  for (const cell of cells) {
    const orderGap = orderGaps.find((gap) => gap.place === `cell ${cell.number}`);
    if (cell.kind === 'markdown') {
      builder.addMarkdown(cell);
    } else {
      builder.addOutputs(cell, orderGap);
    }
  }
  if (builder.parts.length === 0) {
    throw new DeckReadError('nothing_to_show', 'the notebook has no text, chart or printed result that a video could show');
  }
  if (builder.parts.length > MAX_PARTS) {
    throw new DeckReadError('too_large', `the notebook makes ${builder.parts.length} parts, and at most ${MAX_PARTS} can be used; remove some cells`);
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
  #heading: string;

  constructor(notebookName: string) {
    // Until the first heading, parts stand under the file's name.
    const name = drawableText(notebookName, HEADING_FACE);
    this.#heading = 'text' in name && name.text !== '' ? clippedToRoom(name.text, roomFor('heading', FONT_FAMILY)) : 'Notebook';
  }

  addMarkdown(cell: MarkdownCell): void {
    const place = `cell ${cell.number}`;
    for (const section of markdownSections(cell.source)) {
      if (section.pictureCount > 0) {
        this.gaps.push({ place, code: 'picture_left_out', reason: `a picture in the text of ${place} was left out` });
      }
      if (section.heading !== null) {
        this.#addHeading(section.heading, section.level, cell.number);
      }
      this.#addParagraphs(section.paragraphs, cell.number);
    }
  }

  #addHeading(heading: string, level: number, cellNumber: number): void {
    const drawable = drawableText(heading, HEADING_FACE);
    if ('missing' in drawable) {
      this.#addNotDrawable(cellNumber, drawable.missing);
      return;
    }
    if (drawable.text === '') {
      return;
    }
    // Only the notebook's own title gets a part of its own; another heading stands above what
    // follows it.
    if (this.parts.length === 0 && level === 1) {
      const title = clippedToRoom(drawable.text, roomFor('title', FONT_FAMILY));
      this.#addDrawn(layOutSlide({ kind: 'title', heading: title }, undefined, FONT_FAMILY), { cell: cellNumber }, '');
    }
    this.#heading = clippedToRoom(drawable.text, roomFor('heading', FONT_FAMILY));
  }

  #addParagraphs(paragraphs: string[], cellNumber: number): void {
    const drawable = drawableText(paragraphs.join('\n'), BODY_FACE);
    if ('missing' in drawable) {
      this.#addNotDrawable(cellNumber, drawable.missing);
      return;
    }
    const lines = drawable.text.split('\n').filter((line) => line.trim() !== '');
    for (const page of pagesOfText(lines, roomFor('body', FONT_FAMILY))) {
      this.#addDrawn(layOutText(this.#heading, page), { cell: cellNumber }, '');
    }
  }

  addOutputs(cell: CodeCell, orderGap: SourceGap | undefined): void {
    if (orderGap !== undefined) {
      this.gaps.push(orderGap);
    }
    const { items, gaps } = cellContent(cell);
    this.gaps.push(...gaps);
    const sourceRef = { cell: cell.number, run: cell.runNumber };
    // The planner sees these notes beside the output, so that it does not state an old result as
    // a sure one, and knows what a bare number stands for.
    const warning = orderGap === undefined ? '' : `Take care: ${orderGap.reason}. `;
    const code = withoutLongValues(cell.source.trim()).slice(0, MAX_KEPT_CODE);
    for (const item of items) {
      if (item.kind === 'picture') {
        this.#addPicture(item.png, sourceRef, code, chartLabels(cell.source), warning.trim());
      } else {
        this.#addPrinted(item.text, sourceRef, `${warning}Code of cell ${cell.number}, for context only: ${code}`);
      }
    }
  }

  #addPrinted(text: string, sourceRef: SourceRef, notes: string): void {
    const drawable = drawableText(text, CODE_FACE);
    if ('missing' in drawable) {
      this.#addNotDrawable(sourceRef.cell, drawable.missing);
      return;
    }
    const shown = shortenedOutput(drawable.text);
    if (shown.trim() === '') {
      return;
    }
    if (shown !== drawable.text) {
      const place = `cell ${sourceRef.cell}`;
      this.gaps.push({ place, code: 'output_shortened', reason: `an output of ${place} is larger than a slide, so only its start is shown` });
    }
    this.#addDrawn(layOutSlide({ kind: 'code', heading: this.#heading, code: { text: shown, fact_ids: [] } }, undefined, FONT_FAMILY), sourceRef, notes);
  }

  #addPicture(png: Uint8Array, sourceRef: SourceRef, code: string, labels: string[], notes: string): void {
    const ref = assetRefFor(png, 'image/png');
    this.pictures.set(ref.sha256, { ref, png });
    this.parts.push({
      picture: ref,
      textContext: this.#heading,
      notes,
      elements: (partNumber) => [chartElement(`el_${partNumber}_1`, ref, sourceRef, code, labels)],
    });
  }

  // The last element is what the part is about; one above it is only its heading.
  #addDrawn(placed: PlacedElement[], sourceRef: SourceRef, notes: string): void {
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

  #addNotDrawable(cellNumber: number, missing: string[]): void {
    const place = `cell ${cellNumber}`;
    const examples = missing.slice(0, 3).map(describeCharacter).join(', ');
    this.gaps.push({ place, code: 'text_not_drawable', reason: `a text in ${place} was left out, because the font cannot draw ${examples}` });
  }
}

interface SourceRef {
  cell: number;
  run?: number | null;
}

const MAX_KEPT_CODE = 1_000;

// A chart's picture holds no words that can be cited, so its evidence is what the code says
// about it. `kind` tells the two apart: a label is on the chart, the code is not.
function chartElement(id: string, picture: AssetRef, sourceRef: SourceRef, code: string, labels: string[]): VisualElement {
  const locator = { cell: sourceRef.cell };
  const evidence: EvidenceSpan[] = labels.map((label, index) => ({ id: `${id}:chart_label:${index}`, kind: 'chart_label', text: label, locator }));
  if (code !== '') {
    evidence.push({ id: `${id}:code_source:0`, kind: 'code_source', text: code, locator });
  }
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

// Emoji, and the invisible signs that join them, are decoration; the font has none of them. Any
// other missing character is part of what the text says, so the text cannot be shown without it.
const DECORATION = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Cf}\ufe0f]/gu;
const DRAWABLE_PICTOGRAPHS = new Set(['©', '®', '™', '↔', '↕']);
const CONTROL = /[^\P{Cc}\n]/gu;
const WIDE_SPACE = /[\u00a0\u2000-\u200a\u202f\u3000]/g;

function drawableText(text: string, face: FontFace): { text: string } | { missing: string[] } {
  const plain = text
    .replace(WIDE_SPACE, ' ')
    .replace(CONTROL, '')
    .replace(DECORATION, (character) => (DRAWABLE_PICTOGRAPHS.has(character) ? character : ''));
  // Two spaces are left where an emoji stood between words. Output keeps its columns.
  const tidied = face === CODE_FACE || plain === text ? plain : plain.replace(/ {2,}/g, ' ').replace(/^ | $/gm, '');
  const missing = undrawableCharacters(tidied, face);
  return missing.length > 0 ? { missing } : { text: tidied };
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
