// The words of the tables in a saved HTML output, as lines with columns. Statistics libraries save
// their result tables only as HTML. Nothing is opened as a page: the tags are cut away, scripts and
// styles with them, and only the words in table cells are kept.
import { withoutEntities } from './html-entities.ts';
import { withRaisedSigns } from './raised-text.ts';

export interface HtmlTables {
  tables: string[];
  // True when there are words outside the tables, or more tables, which are not used.
  hasOtherText: boolean;
}

// A tag, a stretch of text, or a "<" that starts neither.
const PIECE = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)(?![a-zA-Z0-9])([^<>]*)>|[^<]+|</g;
const MAX_TABLES = 10;
const MAX_ROWS = 10_000;
// Tags that start a new line or block; other tags, such as 'b', stand inside a word.
const BLOCK_TAGS = new Set(['br', 'p', 'div', 'li', 'ul', 'ol', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'dl', 'dt', 'dd', 'blockquote']);
const MAX_COLUMNS = 50;

interface Cell {
  words: string;
  // Its first column, and how many it covers.
  column: number;
  columnSpan: number;
}

interface OpenTable {
  caption: string;
  rows: Cell[][];
  // For each column, the first row that no cell from above covers.
  freeFromRow: number[];
}

export function htmlTables(html: string): HtmlTables {
  const tables: string[] = [];
  let hasOtherText = false;
  let table: OpenTable | null = null;
  let place: 'cell' | 'caption' | null = null;
  // 'script' or 'style' while inside one: its content is not text.
  let skipped: string | null = null;

  const closeTable = (): void => {
    const text = table === null ? '' : tableText(table);
    if (text !== '' && tables.length < MAX_TABLES) {
      tables.push(text);
    } else {
      hasOtherText ||= text !== '';
    }
    table = null;
    place = null;
  };

  for (const [piece, slash, tagName, attributes = ''] of withRaisedSigns(html).matchAll(PIECE)) {
    const tag = tagName?.toLowerCase();
    if (skipped !== null) {
      skipped = slash === '/' && tag === skipped ? null : skipped;
      continue;
    }
    const open: OpenTable | null = table;
    if (tag === undefined) {
      if (open !== null && place !== null) {
        addWords(open, place, withoutEntities(piece));
      } else if (open === null) {
        hasOtherText ||= withoutEntities(piece).trim() !== '';
      }
      continue;
    }
    if (open !== null && place !== null && BLOCK_TAGS.has(tag)) {
      addWords(open, place, ' ');
    } else if (slash === '/') {
      if (tag === 'table') {
        closeTable();
      } else if (tag === 'td' || tag === 'th' || tag === 'caption') {
        place = null;
      }
    } else if (tag === 'script' || tag === 'style') {
      skipped = tag;
    } else if (tag === 'table') {
      closeTable();
      table = { caption: '', rows: [], freeFromRow: [] };
    } else if (open !== null && tag === 'caption') {
      place = 'caption';
    } else if (open !== null && tag === 'tr') {
      place = null;
      if (open.rows.length < MAX_ROWS) {
        open.rows.push([]);
      }
    } else if (open !== null && (tag === 'td' || tag === 'th')) {
      place = startCell(open, attributes) ? 'cell' : null;
    } else if (open !== null && place !== null && (tag === 'sup' || tag === 'sub')) {
      // One that is never closed, or holds more than a sign.
      addWords(open, place, tag === 'sup' ? '^' : '_');
    }
  }
  closeTable();
  return { tables, hasOtherText };
}

function addWords(table: OpenTable, place: 'cell' | 'caption', words: string): void {
  if (place === 'caption') {
    table.caption += words;
    return;
  }
  const cell = table.rows.at(-1)?.at(-1);
  if (cell !== undefined) {
    cell.words += words;
  }
}

// Adds a cell to the last row, in the first column that is free. False when there is none.
function startCell(table: OpenTable, attributes: string): boolean {
  const rowIndex = table.rows.length - 1;
  const row = table.rows[rowIndex];
  if (row === undefined) {
    return false;
  }
  const before = row.at(-1);
  let column = before === undefined ? 0 : before.column + before.columnSpan;
  while ((table.freeFromRow[column] ?? 0) > rowIndex) {
    column += 1;
  }
  if (column >= MAX_COLUMNS) {
    return false;
  }
  const columnSpan = Math.min(spanOf(attributes, 'colspan'), MAX_COLUMNS - column);
  const rowSpan = Math.min(spanOf(attributes, 'rowspan'), MAX_ROWS);
  for (let covered = column; covered < column + columnSpan; covered += 1) {
    table.freeFromRow[covered] = rowIndex + rowSpan;
  }
  row.push({ words: '', column, columnSpan });
  return true;
}

function spanOf(attributes: string, name: 'colspan' | 'rowspan'): number {
  const digits = new RegExp(`\\b${name}\\s{0,5}=\\s{0,5}["']?(\\d{1,9})`, 'i').exec(attributes)?.[1];
  return Math.max(1, Number(digits ?? 1));
}

const COLUMN_GAP = '  ';
const NUMBER = /^[-+−]?[\d.,]+(?:e[-+]?\d+)?%?$/i;

// Each column as wide as its widest cell; numbers stand to the right, as in a printed table.
function tableText(table: OpenTable): string {
  const rows = table.rows
    .map((row) => row.map((cell) => ({ ...cell, words: tidied(cell.words) })))
    .filter((row) => row.some((cell) => cell.words !== ''));
  const widths: number[] = [];
  const numericColumns = new Set<number>();
  for (const cell of rows.flat()) {
    if (cell.column > 0 && NUMBER.test(cell.words)) {
      numericColumns.add(cell.column);
    }
    const width = cell.columnSpan === 1 ? cell.words.length : 0;
    widths[cell.column] = Math.max(widths[cell.column] ?? 0, width);
  }
  const lines = rows.map((row) => {
    const wordsByColumn = new Map(row.map((cell) => [cell.column, cell.words]));
    return Array.from(widths, (width = 0, column) => {
      const words = wordsByColumn.get(column) ?? '';
      return numericColumns.has(column) ? words.padStart(width) : words.padEnd(width);
    }).join(COLUMN_GAP).trimEnd();
  });
  return [tidied(table.caption), ...lines].filter((line) => line !== '').join('\n');
}

function tidied(words: string): string {
  return words.split(/\s+/).filter((word) => word !== '').join(' ');
}
