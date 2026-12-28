// Builds small notebooks for tests, in the shape Jupyter saves (nbformat 4).
import { pngOf } from './png.ts';

export const PNG_BASE64 = Buffer.from(pngOf(8, 6)).toString('base64');

export function markdownCell(source: string | string[]): object {
  return { cell_type: 'markdown', metadata: {}, source };
}

export function codeCell(source: string, runNumber: number | null, outputs: object[] = []): object {
  return { cell_type: 'code', metadata: {}, execution_count: runNumber, source, outputs };
}

export function printed(text: string | string[], name = 'stdout'): object {
  return { output_type: 'stream', name, text };
}

export function result(data: Record<string, unknown>): object {
  return { output_type: 'execute_result', execution_count: 1, metadata: {}, data };
}

export function shown(data: Record<string, unknown>): object {
  return { output_type: 'display_data', metadata: {}, data };
}

export function notebookBytes(cells: object[], more: object = {}): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: {}, cells, ...more }));
}
