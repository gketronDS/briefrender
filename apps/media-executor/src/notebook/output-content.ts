// What one code cell's saved outputs show: pictures (PNG) and plain texts. Everything else is
// left out and named. Scripts are never read. Jupyter saves most tables as plain text beside their
// HTML, and that text is what is used; only a table that has no such text is read from its HTML.
import type { SourceGap } from '../../../../packages/contracts/src/source-gaps.ts';
import { DeckReadError } from '../errors.ts';
import { usableChartPicture } from './chart-picture.ts';
import { htmlTables } from './html-table.ts';
import { SavedTextSchema } from './read-notebook.ts';
import type { CodeCell } from './read-notebook.ts';

export type ContentItem = { kind: 'picture'; png: Uint8Array } | { kind: 'text'; text: string };

export interface CellContent {
  items: ContentItem[];
  gaps: SourceGap[];
  // All pictures that the cell shows, also those that cannot be used here, and unread HTML.
  pictureCount: number;
}

// More than any notebook made by people; a hostile one could hold millions.
const MAX_ITEMS = 200;
const MAX_GAPS = 1_000;

export function cellContent(cell: CodeCell): CellContent {
  const place = `cell ${cell.number}`;
  let pictureCount = 0;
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
  // Python prints in pieces; pieces that follow each other are one text, also with a warning
  // between them.
  let printed = '';
  const endPrinted = (): void => {
    addText(items, printed);
    printed = '';
  };

  for (const output of cell.outputs) {
    if (items.length > MAX_ITEMS || gaps.length > MAX_GAPS) {
      throw new DeckReadError('too_large', `${place} has more results than can be used`);
    }
    if (output.kind === 'stream' && output.name === 'stdout') {
      printed += output.text;
      continue;
    }
    if (output.kind === 'stream') {
      addGap('warnings_left_out', `the warnings and progress messages of ${place} were left out`, true);
      continue;
    }
    endPrinted();
    switch (output.kind) {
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
  return { items, gaps, pictureCount };

  function addDataOutput(data: Record<string, unknown>): void {
    const isPicture = Object.keys(data).some((type) => PICTURE_LIKE.test(type));
    pictureCount += isPicture ? 1 : 0;
    if (data['image/png'] !== undefined) {
      const picture = usableChartPicture(bytesOfBase64(data['image/png']));
      if ('png' in picture) {
        items.push({ kind: 'picture', png: picture.png });
      } else if (picture.problem === 'see_through') {
        addGap('picture_see_through', `a picture in ${place} has see-through parts of a kind that cannot be used; save it with a solid background`);
      } else {
        addGap('picture_unreadable', `a picture in ${place} is damaged or too large`);
      }
      return;
    }
    const plainText = SavedTextSchema.safeParse(data['text/plain']);
    const text = plainText.success ? plainText.data : '';
    const types = Object.keys(data).filter((type) => type !== 'text/plain');
    if (types.length === 0 && hasPicture && isPlotCallResult(text)) {
      return; // what a plotting call returns, beside the plot itself
    }
    if (text.trim() !== '' && !isOnlyAnObjectName(text) && !isPicture) {
      addText(items, text);
      return;
    }
    const html = isPicture ? undefined : SavedTextSchema.safeParse(data['text/html']).data;
    const { tables, hasOtherText } = htmlTables(html ?? '');
    if (tables.length > 0) {
      tables.forEach((table) => addText(items, table));
      if (hasOtherText) {
        addGap('text_beside_table_left_out', `the words beside a table in ${place} were left out`, true);
      }
      return;
    }
    if (html !== undefined) {
      pictureCount += 1; // it may be a chart: scripts that draw one are saved as HTML
    }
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

// "Text(0.5, 1.0, 'Sales')", or a list with '<matplotlib.lines.Line2D at 0x7f…>' or
// '<BarContainer object of 10 artists>' in it. Other lists that hold an object can be a result.
function isPlotCallResult(text: string): boolean {
  return isOnlyAnObjectName(text) || /^\s*(?:Text|Axes\w*)\(/.test(text) || /^\s*(?:array)?[[(][^{}]*<(?:matplotlib\.|seaborn\.|a list of \d|BarContainer |Axes)/.test(text);
}

// Formats that are looked at, not read. The text beside one is only its name, such as 'Chart()'.
const PICTURE_LIKE = /^image\/|plotly|vega|bokeh|javascript|widget/;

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

// Null when it is not base64.
function bytesOfBase64(saved: unknown): Uint8Array | null {
  const base64 = SavedTextSchema.safeParse(saved);
  if (!base64.success || !/^[A-Za-z0-9+/=\s]*$/.test(base64.data)) {
    return null;
  }
  return new Uint8Array(Buffer.from(base64.data, 'base64'));
}
