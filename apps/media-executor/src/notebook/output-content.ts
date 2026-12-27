// What one code cell's saved outputs show: pictures (PNG) and plain texts. Everything else is
// left out and named. An output's HTML and scripts are never read: Jupyter saves a table as plain
// text beside its HTML, and that text is what is used.
import type { SourceGap } from '../../../../packages/contracts/src/source-gaps.ts';
import { isCompletePng } from '../brief-deck/brand.ts';
import { readPngSize } from '../slide-images.ts';
import { SavedTextSchema } from './read-notebook.ts';
import type { CodeCell } from './read-notebook.ts';

export type ContentItem = { kind: 'picture'; png: Uint8Array } | { kind: 'text'; text: string };

export interface CellContent {
  items: ContentItem[];
  gaps: SourceGap[];
}

export function cellContent(cell: CodeCell): CellContent {
  const place = `cell ${cell.number}`;
  const items: ContentItem[] = [];
  const gaps: SourceGap[] = [];
  const gapCodes = new Set<string>();
  const addGap = (code: string, reason: string, oncePerCell = false): void => {
    if (!oncePerCell || !gapCodes.has(code)) {
      gaps.push({ place, code, reason });
    }
    gapCodes.add(code);
  };
  const hasPicture = cell.outputs.some((output) => output.kind === 'data' && output.data['image/png'] !== undefined);
  // Python prints in pieces; pieces that follow each other are one text.
  let printed = '';
  const endPrinted = (): void => {
    addText(items, printed);
    printed = '';
  };

  for (const output of cell.outputs) {
    if (output.kind === 'stream' && output.name === 'stdout') {
      printed += output.text;
      continue;
    }
    endPrinted();
    switch (output.kind) {
      case 'stream':
        addGap('warnings_left_out', `the warnings and progress messages of ${place} were left out`, true);
        break;
      case 'error':
        // The name only: the message and the traceback can quote private data.
        addGap('cell_failed', `${place} stopped with an error (${output.errorName.slice(0, 60)})`);
        break;
      case 'unknown':
        addGap('output_unsupported', `an output of ${place} is of an unknown kind (${output.type.slice(0, 60)})`);
        break;
      case 'data':
        addDataOutput(output.data);
    }
  }
  endPrinted();
  return { items, gaps };

  function addDataOutput(data: Record<string, unknown>): void {
    if (data['image/png'] !== undefined) {
      const png = decodedPng(data['image/png']);
      if (png === null) {
        addGap('picture_unreadable', `a picture in ${place} is damaged or larger than ${MAX_PICTURE_SIDE_PX} pixels a side`);
      } else {
        items.push({ kind: 'picture', png });
      }
      return;
    }
    const plainText = SavedTextSchema.safeParse(data['text/plain']);
    const text = plainText.success ? plainText.data : '';
    if (hasPicture && namesAnObject(text)) {
      return; // what a plotting call returns, beside the plot itself
    }
    if (text.trim() !== '' && !isOnlyAnObjectName(text)) {
      addText(items, text);
      return;
    }
    const types = Object.keys(data).filter((type) => type !== 'text/plain');
    if (types.length > 0) {
      addGap('output_unsupported', `an output of ${place} cannot be read (${types.join(', ').slice(0, 120)}); save it as a picture or print it as text`);
    }
  }
}

function addText(items: ContentItem[], text: string): void {
  const cleaned = cleanedOutput(text);
  if (cleaned !== '') {
    items.push({ kind: 'text', text: cleaned });
  }
}

// '<Figure size 640x480 with 1 Axes>': Python's name for an object, which says nothing.
function isOnlyAnObjectName(text: string): boolean {
  return /^\s*\[?<[^<>]*>\]?\s*$/.test(text);
}

function namesAnObject(text: string): boolean {
  return /<[A-Za-z_][^<>]*>|^(?:Text|Axes\w*)\(/.test(text);
}

const TERMINAL_CODE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const TAB_WIDTH = 8;

// The text as a terminal would leave it: no colour codes, tabs as spaces, and of a line that was
// written over again and again (a progress count) only the last state.
function cleanedOutput(text: string): string {
  const lines = text.replace(TERMINAL_CODE, '').replace(/\r\n/g, '\n').split('\n');
  const finalLines = lines.map((line) => {
    const lastState = line.split('\r').filter((state) => state !== '').at(-1) ?? '';
    return withTabsAsSpaces(lastState).trimEnd();
  });
  const firstUsed = finalLines.findIndex((line) => line !== '');
  return firstUsed === -1 ? '' : finalLines.slice(firstUsed).join('\n').trimEnd();
}

function withTabsAsSpaces(line: string): string {
  const [first = '', ...others] = line.split('\t');
  const pieces = [first];
  let width = first.length;
  for (const piece of others) {
    const gap = TAB_WIDTH - (width % TAB_WIDTH);
    pieces.push(' '.repeat(gap), piece);
    width += gap + piece.length;
  }
  return pieces.join('');
}

// A small file can unpack to an enormous picture, which FFmpeg would have to hold in memory.
const MAX_PICTURE_SIDE_PX = 8_000;

function decodedPng(saved: unknown): Uint8Array | null {
  const base64 = SavedTextSchema.safeParse(saved);
  if (!base64.success || !/^[A-Za-z0-9+/=\s]*$/.test(base64.data)) {
    return null;
  }
  const png = new Uint8Array(Buffer.from(base64.data, 'base64'));
  const size = readPngSize(png);
  if (size === null || !isCompletePng(png)) {
    return null;
  }
  const isUsable = Math.min(size.width, size.height) >= 1 && Math.max(size.width, size.height) <= MAX_PICTURE_SIDE_PX;
  return isUsable ? png : null;
}
