// The deck.json that `decompose` writes from a PowerPoint, PDF or notebook -> source material.
// Those readers cut a file into parts to show; a story needs the words with their places.
import { cleanSourceText, MAX_PASSAGES, splitIntoPassageTexts, tableText } from '../../../packages/contracts/src/source-material.ts';
import type { MaterialGap, Passage, SourceMaterial } from '../../../packages/contracts/src/source-material.ts';
import type { Deck, SourceUnit, VisualElement } from '../../../packages/contracts/src/deck.ts';
import { shortened } from './short-text.ts';

export type MaterialFromDeck = { status: 'made'; material: unknown } | { status: 'refused'; reason: string };

const KIND_OF_FORMAT: Readonly<Record<string, SourceMaterial['kind']>> = { pptx: 'deck', pdf: 'pdf', ipynb: 'notebook' };
const PLACE_OF_UNIT: Readonly<Record<string, string>> = { page: 'page', cell: 'cell' };
// Elements that name what follows, as the readers and the slide layout mark them.
const HEADING_ROLES: readonly (string | undefined)[] = ['title', 'heading'];
const SHA256 = /^[0-9a-f]{64}$/;
const HAS_WORD_OR_NUMBER = /[\p{L}\p{N}]/u;
const MAX_HEADING_CHARACTERS = 200;
// "Results" says nothing alone. "Revenue grew 12%" does, and on many slides only the title says it.
const MIN_WORDS_OF_A_CLAIM = 4;
const MIN_WORDS_WITH_A_NUMBER = 2;

interface Piece {
  kind: Passage['kind'];
  text: string;
  rows?: string[][];
}

// The result is not checked here: the caller gives it to parseSourceMaterial.
export function materialFromDeck(deck: Deck): MaterialFromDeck {
  const format = String(deck.source.format);
  const kind = Object.hasOwn(KIND_OF_FORMAT, format) ? KIND_OF_FORMAT[format] : undefined;
  if (kind === undefined) {
    return refused('deck.json was not made from a PowerPoint, PDF or notebook, so there is no source to read');
  }
  const sha256 = String(deck.source.sha256);
  if (!SHA256.test(sha256)) {
    return refused('deck.json does not say which file it was made from');
  }
  const filename = oneLine(String(deck.source.filename ?? '')) || 'the file';
  const passages: Omit<Passage, 'id'>[] = [];
  const gaps = gapsOf(deck);
  for (const unit of deck.units) {
    const elements = unit.element_ids.flatMap((id) => (Object.hasOwn(deck.elements, id) ? [deck.elements[id] as VisualElement] : []));
    passages.push(...unitPassages(unit, elements, filename));
  }
  if (passages.length === 0) {
    return refused('the file has no words that a story could use');
  }
  if (passages.length > MAX_PASSAGES) {
    gaps.push({ place: 'the end of the file', code: 'too_long', reason: `only the first ${MAX_PASSAGES} passages were kept` });
  }
  const material = {
    schema_version: 1,
    id: `src_${sha256.slice(0, 16)}`,
    kind,
    title: titleOf(deck) || filename.replace(/\.[A-Za-z0-9]{1,5}$/, ''),
    // A file that came from a link has the address there.
    origin: { filename, sha256, ...(isWebAddress(deck.source.url) ? { url: deck.source.url } : {}) },
    // Numbered in reading order: the same file always gives the same ids.
    passages: passages.slice(0, MAX_PASSAGES).map((passage, index) => ({ id: `p${index + 1}`, ...passage })),
    gaps: gaps.slice(-500),
  };
  return { status: 'made', material };
}

function refused(problem: string): MaterialFromDeck {
  return { status: 'refused', reason: `A story cannot be made from this folder: ${problem}.` };
}

function unitPassages(unit: SourceUnit, elements: VisualElement[], filename: string): Omit<Passage, 'id'>[] {
  const headings = elements.filter((element) => HEADING_ROLES.includes(element.role));
  const section = headings.map((element) => oneLine(element.text ?? '')).filter((heading) => heading !== '');
  const content = elements.filter((element) => !headings.includes(element));
  const headingPieces = section.filter(saysSomething).flatMap((heading) => textPieces('text', heading));
  const pieces = content.flatMap((element) => elementPieces(element, unit));
  // What a presenter says is part of a slide deck. The notes of other files are the reader's own.
  const notes = unit.kind === 'slide' ? textPieces('text', unit.speaker_notes) : [];
  const place = `${PLACE_OF_UNIT[unit.kind] ?? 'slide'} ${numberOfUnit(unit, elements)}`;
  const passageOf = (piece: Piece, locator: string) => ({ ...piece, section, source: { kind: 'document' as const, name: filename, locator } });
  return [...[...headingPieces, ...pieces].map((piece) => passageOf(piece, place)), ...notes.map((piece) => passageOf(piece, `${place}, notes`))];
}

function saysSomething(heading: string): boolean {
  const words = heading.split(' ').filter((word) => /\p{L}/u.test(word)).length;
  return words >= (/\d/.test(heading) ? MIN_WORDS_WITH_A_NUMBER : MIN_WORDS_OF_A_CLAIM);
}

// One notebook cell can make several parts, so a part's own number is not the cell's.
function numberOfUnit(unit: SourceUnit, elements: VisualElement[]): number {
  const cell = elements[0]?.source_ref.cell;
  return unit.kind === 'cell' && typeof cell === 'number' ? cell : unit.index;
}

function elementPieces(element: VisualElement, unit: SourceUnit): Piece[] {
  if (element.table !== null) {
    return tablePieces(element.table);
  }
  if (element.native_chart !== null) {
    return tablePieces(chartRows(element.native_chart));
  }
  if (element.text !== null) {
    const isPrinted = element.kind === 'code_output';
    return textPieces(isPrinted ? (unit.kind === 'cell' ? 'result' : 'code') : 'text', element.text);
  }
  // A notebook's chart is a picture; the title and axis names that its code sets can be cited.
  const labels = element.evidence.filter((span) => span.kind === 'chart_label').map((span) => span.text);
  return textPieces('data', labels.join('\n'));
}

function textPieces(kind: Piece['kind'], rawText: string): Piece[] {
  const text = cleanSourceText(rawText);
  // A page number or a lone sign tells a story nothing.
  if (!HAS_WORD_OR_NUMBER.test(text) || /^\d{1,4}$/.test(text)) {
    return [];
  }
  return splitIntoPassageTexts(text).map((piece) => ({ kind, text: piece }));
}

function tablePieces(rows: string[][]): Piece[] {
  const cleanRows = rows.map((row) => row.map((cell) => oneLine(cell)));
  const pieces = textPieces('table', tableText(cleanRows));
  const cells = cleanRows.map((row) => row.map((cell) => shortened(cell, 300)));
  const isSmallTable = pieces.length === 1 && rows.length >= 2 && rows.length <= 200 && rows.every((row) => row.length >= 1 && row.length <= 30);
  return pieces.map((piece) => (isSmallTable ? { ...piece, rows: cells } : piece));
}

// A chart as the table behind it: one row per category, one column per series.
function chartRows(chart: Record<string, unknown>): string[][] {
  const categories = listOf(chart.categories).map(cellText);
  const series = listOf(chart.series).map((entry) => (typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : {}));
  const axes = [chart.axis_titles, chart.y_axis].map((entry) => (typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : {}));
  const valueName = cellText(axes[0]?.value ?? axes[1]?.label ?? '');
  const header = ['', ...series.map((entry) => cellText(entry.name ?? '') || valueName)];
  const unitRow = valueName !== '' && !header.includes(valueName) ? [[valueName]] : [];
  return [...unitRow, header, ...categories.map((category, index) => [category, ...series.map((entry) => cellText(listOf(entry.values)[index] ?? ''))])];
}

function isWebAddress(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 2_000 && URL.canParse(value) && new URL(value).protocol === 'https:';
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function cellText(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

function titleOf(deck: Deck): string {
  const titled = typeof deck.source.title === 'string' ? deck.source.title : Object.values(deck.elements).find((element) => element.role === 'title')?.text;
  return oneLine(titled ?? '');
}

// What the readers could not give. Both lists are free records, so every field is checked.
function gapsOf(deck: Deck): MaterialGap[] {
  const recorded = [...listOf(deck.source.gaps), ...listOf(deck.source.skipped_shapes)];
  return recorded.flatMap((entry) => {
    const { place, slide, code, reason } = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>;
    const shownPlace = typeof place === 'string' ? oneLine(place) : `slide ${Number(slide)}`;
    const shownReason = typeof reason === 'string' ? oneLine(reason) : '';
    const isUsable = shownPlace !== '' && shownReason !== '' && typeof code === 'string' && /^[a-z][a-z0-9_]{0,59}$/.test(code);
    return isUsable ? [{ place: shownPlace, code, reason: shownReason }] : [];
  });
}

function oneLine(text: string): string {
  return shortened(cleanSourceText(text).replace(/\s+/g, ' ').trim(), MAX_HEADING_CHARACTERS);
}
