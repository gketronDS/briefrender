// What a video can be made from. The server and the page both use this list, so a new kind of file
// is one entry here, and in make-video.ts the command that reads it.
export interface SourceKind {
  // For a deck, the word that sniffDeckFormat (apps/media-executor/src/sniff.ts) gives its bytes.
  id: 'pptx' | 'brief';
  label: string;
  extension: string;
  maxBytes: number;
}

export const SOURCE_KINDS: readonly SourceKind[] = [
  // `decompose` accepts 500 MB unpacked. The file itself is held in memory, so it gets less.
  { id: 'pptx', label: 'a PowerPoint', extension: '.pptx', maxBytes: 100_000_000 },
  // MAX_BRIEF_BYTES of the brief contract.
  { id: 'brief', label: 'a brief', extension: '.json', maxBytes: 1_000_000 },
];

export const MAX_SOURCE_BYTES = Math.max(...SOURCE_KINDS.map((kind) => kind.maxBytes));

export function megabytes(bytes: number): string {
  return `${bytes / 1_000_000} MB`;
}

// 'a PowerPoint (.pptx) or a brief (.json)'
export function allKinds(): string {
  return SOURCE_KINDS.map(({ label, extension }) => `${label} (${extension})`).join(' or ');
}

export function allKindsWithSizes(): string {
  return SOURCE_KINDS.map(({ label, extension, maxBytes }) => `${label} (${extension}, up to ${megabytes(maxBytes)})`).join(' or ');
}

export function tooLargeSentence(kind: SourceKind): string {
  return `This file is too large: ${kind.label} may have up to ${megabytes(kind.maxBytes)}.`;
}

// By its name alone, before anything is sent. The server looks at the bytes.
export function kindByName(fileName: string): SourceKind | null {
  return SOURCE_KINDS.find((kind) => fileName.toLowerCase().endsWith(kind.extension)) ?? null;
}

// Why this file cannot be used, or null.
export function fileProblem(fileName: string, size: number): string | null {
  const kind = kindByName(fileName);
  if (kind === null) {
    return `“${fileName}” cannot be used. Choose ${allKinds()}.`;
  }
  return size > kind.maxBytes ? tooLargeSentence(kind) : null;
}
