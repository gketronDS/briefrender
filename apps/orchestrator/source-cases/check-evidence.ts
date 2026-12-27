// Checks that a case's evidence really is in its sources: the file has the recorded fingerprint,
// and the quoted words stand at the place that is named. It cannot say whether the words support
// the claim. A person does that when they approve the case.
import { createHash } from 'node:crypto';
import { evidenceOf } from './case-schema.ts';
import type { Evidence, Locator, Source, SourceCase } from './case-schema.ts';

export type EvidenceResult = 'found' | 'not_found' | 'not_checked';

export interface EvidenceCheck {
  ownerId: string;
  sourceId: string;
  result: EvidenceResult;
  // Why, unless it was found.
  reason: string | null;
}

// Returns a file's bytes, or null when the file is not there.
export type ReadSource = (source: Source) => Promise<Uint8Array | null>;

export interface SourceCheck {
  sourceId: string;
  problem: string | null;
}

interface LoadedSources {
  sources: SourceCheck[];
  bytesById: Map<string, Uint8Array>;
}

async function loadSources(sourceCase: SourceCase, readSource: ReadSource): Promise<LoadedSources> {
  const bytesById = new Map<string, Uint8Array>();
  const sources: SourceCheck[] = [];
  for (const source of sourceCase.input.sources) {
    const bytes = await readSource(source);
    if (bytes === null) {
      // A git_file is allowed to be absent: it is fetched for a run and may not be kept here.
      sources.push({ sourceId: source.id, problem: source.kind === 'kept_file' ? `${source.path} is missing` : null });
    } else if (createHash('sha256').update(bytes).digest('hex') !== source.sha256) {
      sources.push({ sourceId: source.id, problem: `${source.path} is not the recorded version: its fingerprint differs` });
    } else {
      sources.push({ sourceId: source.id, problem: null });
      bytesById.set(source.id, bytes);
    }
  }
  return { sources, bytesById };
}

export async function checkEvidence(sourceCase: SourceCase, readSource: ReadSource): Promise<{ sources: SourceCheck[]; evidence: EvidenceCheck[] }> {
  const { sources, bytesById } = await loadSources(sourceCase, readSource);
  const evidence = evidenceOf(sourceCase).map(({ ownerId, evidence: piece }) => {
    const checked = checkPiece(piece, bytesById.get(piece.source_id));
    return { ownerId, sourceId: piece.source_id, ...checked };
  });
  return { sources, evidence };
}

type Checked = Pick<EvidenceCheck, 'result' | 'reason'>;

function checkPiece(piece: Evidence, bytes: Uint8Array | undefined): Checked {
  if (bytes === undefined) {
    return { result: 'not_checked', reason: 'the source file is not here, or is not the recorded version' };
  }
  const place = textAt(piece.locator, bytes);
  if (place.status !== 'read') {
    return { result: place.status === 'missing' ? 'not_found' : 'not_checked', reason: place.reason };
  }
  const isThere = oneSpaced(place.text).includes(oneSpaced(piece.supporting_excerpt));
  return isThere ? { result: 'found', reason: null } : { result: 'not_found', reason: 'the quoted words are not at that place' };
}

// Line breaks and indentation do not count: a quote may run over several lines.
function oneSpaced(text: string): string {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim();
}

type Place = { status: 'read'; text: string } | { status: 'missing' | 'unreadable'; reason: string };

function textAt(locator: Locator, bytes: Uint8Array): Place {
  switch (locator.type) {
    case 'line_range':
      return linesOf(new TextDecoder().decode(bytes), locator.start, locator.end);
    case 'notebook_cell':
      return notebookCell(bytes, locator.cell, locator.part);
    case 'json_pointer':
      return jsonValue(bytes, locator.pointer);
    case 'pdf_page':
    case 'slide_shape':
    case 'place':
      return { status: 'unreadable', reason: `code cannot read a ${locator.type} yet, so a person has to look` };
  }
}

function linesOf(text: string, start: number, end: number): Place {
  const lines = text.split(/\r?\n/);
  if (end > lines.length) {
    return { status: 'missing', reason: `the file has only ${lines.length} lines` };
  }
  return { status: 'read', text: lines.slice(start - 1, end).join('\n') };
}

function parsedJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
}

function fieldOf(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null && Object.hasOwn(value, name) ? (value as Record<string, unknown>)[name] : undefined;
}

// A notebook keeps a text as one string or as a list of lines.
function joinedText(value: unknown): string {
  return Array.isArray(value) ? value.join('') : typeof value === 'string' ? value : '';
}

function notebookCell(bytes: Uint8Array, cellNumber: number, part: 'source' | 'output'): Place {
  const cells = fieldOf(parsedJson(bytes), 'cells');
  if (!Array.isArray(cells)) {
    return { status: 'unreadable', reason: 'the file is not a notebook' };
  }
  const cell: unknown = cells[cellNumber - 1];
  if (cell === undefined) {
    return { status: 'missing', reason: `the notebook has only ${cells.length} cells` };
  }
  if (part === 'source') {
    return { status: 'read', text: joinedText(fieldOf(cell, 'source')) };
  }
  const outputs = fieldOf(cell, 'outputs');
  const texts = (Array.isArray(outputs) ? outputs : []).flatMap((output) => [
    joinedText(fieldOf(output, 'text')),
    joinedText(fieldOf(fieldOf(output, 'data'), 'text/plain')),
  ]);
  return { status: 'read', text: texts.join('\n') };
}

function jsonValue(bytes: Uint8Array, pointer: string): Place {
  let value = parsedJson(bytes);
  for (const part of pointer.slice(1).split('/')) {
    // RFC 6901 writes "/" as "~1" and "~" as "~0".
    value = fieldOf(value, part.replaceAll('~1', '/').replaceAll('~0', '~'));
  }
  if (value === undefined) {
    return { status: 'missing', reason: `there is nothing at ${pointer}` };
  }
  return { status: 'read', text: typeof value === 'string' ? value : JSON.stringify(value) };
}
