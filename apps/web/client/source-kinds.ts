// The files that a video can be made from. The server and the page both use this list. takeIn
// (apps/cli/src/take-in.ts) reads every kind but a brief, so a new kind is one entry in
// intake-files.ts.
import { INTAKE_FILE_KINDS } from '../../../packages/contracts/src/intake-files.ts';

export interface SourceKind {
  // A brief is an approved story already. A 'source' is read, and its story comes next.
  id: 'brief' | 'source';
  name: string;
  extensions: readonly string[];
  maxBytes: number;
}

export const SOURCE_KINDS: readonly SourceKind[] = [
  ...INTAKE_FILE_KINDS.map((kind) => ({ ...kind, id: 'source' as const })),
  // MAX_BRIEF_BYTES of the brief contract.
  { id: 'brief', name: 'Briefrender brief', extensions: ['.json'], maxBytes: 1_000_000 },
];

export const MAX_SOURCE_BYTES = Math.max(...SOURCE_KINDS.map((kind) => kind.maxBytes));

export function megabytes(bytes: number): string {
  return `${bytes / 1_000_000} MB`;
}

export function tooLargeSentence(maxBytes: number): string {
  return `This file is too large: a file of this kind may have up to ${megabytes(maxBytes)}.`;
}

// 'PowerPoint (.pptx) and PDF (.pdf), up to 50 MB; Briefrender brief (.json), up to 1 MB'
export function allKindsWithSizes(): string {
  const sizes = [...new Set(SOURCE_KINDS.map((kind) => kind.maxBytes))];
  return sizes.map((maxBytes) => `${namesOf(SOURCE_KINDS.filter((kind) => kind.maxBytes === maxBytes))}, up to ${megabytes(maxBytes)}`).join('; ');
}

function namesOf(kinds: readonly SourceKind[]): string {
  const names = kinds.map(({ name, extensions }) => `${name} (${extensions[0]})`);
  const last = names.pop() ?? '';
  return names.length === 0 ? last : `${names.join(', ')} and ${last}`;
}

// By its name alone, before anything is sent. The server looks at the bytes.
export function kindByName(fileName: string): SourceKind | null {
  return SOURCE_KINDS.find(({ extensions }) => extensions.some((extension) => fileName.toLowerCase().endsWith(extension))) ?? null;
}

// Why this file cannot be used, or null.
export function fileProblem(fileName: string, size: number): string | null {
  const kind = kindByName(fileName);
  if (kind === null) {
    return `“${fileName}” cannot be used. These can: ${allKindsWithSizes()}.`;
  }
  return size > kind.maxBytes ? tooLargeSentence(kind.maxBytes) : null;
}
