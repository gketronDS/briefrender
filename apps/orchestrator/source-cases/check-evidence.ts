// Checks that a case's evidence really is in its sources: the file has the recorded fingerprint,
// and the quoted words stand at the place that is named. It cannot say whether the words support
// the claim. A person does that when they approve the case.
import { createHash } from 'node:crypto';
import { evidenceOf } from './case-schema.ts';
import type { Evidence, Locator, Source, SourceCase } from './case-schema.ts';

// `needs_person`: code cannot read that place. `no_source`: the file is not here to look in.
export type EvidenceResult = 'found' | 'not_found' | 'needs_person' | 'seen_by_person' | 'no_source';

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
  // False for a file that may not be kept here and has not been fetched.
  isHere: boolean;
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
      const problem = source.kind === 'kept_file' ? `${source.path} is missing` : null;
      sources.push({ sourceId: source.id, isHere: false, problem });
    } else if (createHash('sha256').update(bytes).digest('hex') !== source.sha256) {
      sources.push({ sourceId: source.id, isHere: true, problem: `${source.path} is not the recorded version: its fingerprint differs` });
    } else {
      sources.push({ sourceId: source.id, isHere: true, problem: null });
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
    return { result: 'no_source', reason: 'the source file is not here, or is not the recorded version' };
  }
  const place = textAt(piece.locator, bytes);
  if (place.status === 'missing') {
    return { result: 'not_found', reason: place.reason };
  }
  if (place.status === 'unreadable') {
    return piece.seen_by_person ? { result: 'seen_by_person', reason: null } : { result: 'needs_person', reason: place.reason };
  }
  const isThere = place.texts.some((text) => holdsQuote(oneSpaced(text), oneSpaced(piece.supporting_excerpt)));
  return isThere ? { result: 'found', reason: null } : { result: 'not_found', reason: 'the quoted words are not at that place' };
}

// Line breaks and indentation do not count: a quote may run over several lines.
function oneSpaced(text: string): string {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim();
}

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

// The quote as whole words, so that "20%" is not found in "120%".
function holdsQuote(text: string, quote: string): boolean {
  for (let start = text.indexOf(quote); start !== -1; start = text.indexOf(quote, start + 1)) {
    const end = start + quote.length;
    const cutsFirstWord = LETTER_OR_DIGIT.test(quote.charAt(0)) && LETTER_OR_DIGIT.test(text.charAt(start - 1));
    const cutsLastWord = LETTER_OR_DIGIT.test(quote.at(-1) ?? '') && LETTER_OR_DIGIT.test(text.charAt(end));
    if (!cutsFirstWord && !cutsLastWord) {
      return true;
    }
  }
  return false;
}

// Several texts when the place has separate parts: a quote must be in one of them, not across two.
type Place = { status: 'read'; texts: string[] } | { status: 'missing'; reason: string } | { status: 'unreadable'; reason: string };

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
  // A line break at the very end closes the last line and does not begin another.
  const lines = text.replace(/\r?\n$/, '').split(/\r?\n/);
  if (end > lines.length) {
    return { status: 'missing', reason: `the file has only ${lines.length} lines` };
  }
  return { status: 'read', texts: [lines.slice(start - 1, end).join('\n')] };
}

function parsedJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
}

function fieldOf(value: unknown, name: string): unknown {
  if (typeof value !== 'object' || value === null || !Object.hasOwn(value, name)) {
    return undefined;
  }
  // A list has a `length` of its own, which is nothing that the file says.
  if (Array.isArray(value) && !/^\d+$/.test(name)) {
    return undefined;
  }
  return (value as Record<string, unknown>)[name];
}

// A notebook keeps a text as one string or as a list of lines.
function joinedText(value: unknown): string {
  if (Array.isArray(value)) {
    return value.join('');
  }
  return typeof value === 'string' ? value : '';
}

function notebookCell(bytes: Uint8Array, cellNumber: number, part: 'source' | 'output'): Place {
  const cells = fieldOf(parsedJson(bytes), 'cells');
  if (!Array.isArray(cells)) {
    return { status: 'missing', reason: 'the file is not a notebook' };
  }
  const cell: unknown = cells[cellNumber - 1];
  if (cell === undefined) {
    return { status: 'missing', reason: `the notebook has only ${cells.length} cells` };
  }
  if (part === 'source') {
    return { status: 'read', texts: [joinedText(fieldOf(cell, 'source'))] };
  }
  const outputs = fieldOf(cell, 'outputs');
  const texts = (Array.isArray(outputs) ? outputs : []).flatMap((output) => [
    joinedText(fieldOf(output, 'text')),
    joinedText(fieldOf(fieldOf(output, 'data'), 'text/plain')),
  ]);
  return { status: 'read', texts };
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
  return { status: 'read', texts: [typeof value === 'string' ? value : JSON.stringify(value)] };
}
