// A saved Jupyter or Colab notebook (.ipynb, a JSON file) as a list of plain cells. The file is
// only parsed: nothing in it is ever run, and nothing it links to is fetched.
import { z } from 'zod';
import { DeckReadError } from '../errors.ts';

export interface MarkdownCell {
  kind: 'markdown';
  // Its place in the notebook, counted from 1.
  number: number;
  source: string;
}

export interface CodeCell {
  kind: 'code';
  number: number;
  source: string;
  // Jupyter counts the runs of a session: the cell run last has the highest number. Null when
  // the cell was not run, or the number was cleared.
  runNumber: number | null;
  outputs: CellOutput[];
}

// A raw cell, or one of a kind that is not known; only its place is kept.
export interface OtherCell {
  kind: 'other';
  number: number;
}

export type NotebookCell = MarkdownCell | CodeCell | OtherCell;

export type CellOutput =
  | { kind: 'stream'; name: string; text: string }
  // The same result in several formats, by media type; what each holds is checked when used.
  | { kind: 'data'; data: Record<string, unknown> }
  | { kind: 'error'; errorName: string }
  | { kind: 'unknown'; type: string };

const MAX_NOTEBOOK_BYTES = 64 * 1024 * 1024;
const MAX_CELLS = 5_000;

// The format saves a long text as one string or as a list of its lines.
export const SavedTextSchema = z.union([z.string(), z.array(z.string()).transform((lines) => lines.join(''))]);

const OutputSchema = z.looseObject({
  output_type: z.string(),
  name: z.string().default(''),
  text: SavedTextSchema.default(''),
  data: z.record(z.string(), z.unknown()).default({}),
  ename: z.string().default(''),
});

const CellSchema = z.looseObject({
  cell_type: z.string(),
  source: SavedTextSchema.default(''),
  execution_count: z.number().int().nullable().default(null),
  outputs: z.array(OutputSchema).default([]),
});

const NotebookSchema = z.looseObject({ nbformat: z.literal(4), cells: z.array(CellSchema) });

export function readNotebook(bytes: Uint8Array): NotebookCell[] {
  if (bytes.length > MAX_NOTEBOOK_BYTES) {
    throw new DeckReadError('too_large', 'the notebook is larger than 64 MB');
  }
  const file = parseJson(bytes);
  // Before the check of each cell, which takes long for millions of them.
  if (typeof file === 'object' && file !== null && 'cells' in file && Array.isArray(file.cells) && file.cells.length > MAX_CELLS) {
    throw new DeckReadError('too_large', `the notebook has ${file.cells.length} cells, and at most ${MAX_CELLS} can be read`);
  }
  const parsed = NotebookSchema.safeParse(file);
  if (!parsed.success) {
    const place = parsed.error.issues[0]?.path.join('.') ?? '';
    const message =
      place === 'nbformat'
        ? 'the file is not a version 4 notebook; open it in Jupyter, save it, and use the saved file'
        : `the notebook is not valid at ${place === '' ? 'its top level' : place}`;
    throw new DeckReadError('invalid_notebook', message, { cause: parsed.error });
  }

  const cells: NotebookCell[] = [];
  for (const [index, cell] of parsed.data.cells.entries()) {
    const number = index + 1;
    if (cell.cell_type === 'markdown') {
      cells.push({ kind: 'markdown', number, source: cell.source });
    } else if (cell.cell_type === 'code') {
      cells.push({ kind: 'code', number, source: cell.source, runNumber: cell.execution_count, outputs: cell.outputs.map(outputOf) });
    } else {
      cells.push({ kind: 'other', number });
    }
  }
  return cells;
}

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (error) {
    throw new DeckReadError('invalid_notebook', 'the notebook is damaged: it is not valid JSON', { cause: error });
  }
}

function outputOf(output: z.output<typeof OutputSchema>): CellOutput {
  switch (output.output_type) {
    case 'stream':
      return { kind: 'stream', name: output.name, text: output.text };
    case 'execute_result':
    case 'display_data':
      return { kind: 'data', data: output.data };
    case 'error':
      return { kind: 'error', errorName: output.ename };
    default:
      return { kind: 'unknown', type: output.output_type };
  }
}
