// Reads a job folder for saving: its two documents exactly as they are written, and the size,
// hash and type of each file the deck names. It writes nothing. The caller holds the plan lock
// when it is going to save what it reads.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { printableLine } from '../../../packages/contracts/src/printable-text.ts';
import { isSafeRelativePath } from '../../../packages/contracts/src/safe-path.ts';
import { deckFileReferences } from '../../../packages/server/src/projects/deck-files.ts';
import type { FileReference, LocalFile } from '../../../packages/server/src/projects/deck-files.ts';
import { MAX_FILES, prepareVersion } from '../../../packages/server/src/projects/prepare-version.ts';
import type { PreparedVersion } from '../../../packages/server/src/projects/prepare-version.ts';
import { resolveJobFile } from '../../media-executor/src/job-files.ts';
import { sniffMediaType } from '../../media-executor/src/pptx/assets.ts';
import { readDeckFile, readPlanFile } from './edit-files.ts';
import { fileSystemError } from './plan-files.ts';
import { refused } from './project-refusal.ts';
import type { Refused } from './project-refusal.ts';

// How a file is recognised: from how many of its first bytes, and what they say.
export interface FileKind {
  firstBytes: number;
  mediaTypeOf(firstBytes: Uint8Array, sizeBytes: number): string;
}

// 16 bytes are more than any picture type needs.
const PICTURE: FileKind = { firstBytes: 16, mediaTypeOf: sniffMediaType };

export interface JobFolder {
  status: 'read';
  // The parsed JSON, not the contract's result: that has defaults filled in, and a project must
  // come back with the keys the folder had.
  deckJson: unknown;
  // Null when there is no plan yet.
  planJson: unknown | null;
  files: LocalFile[];
}

export async function readJobFolder(folder: string): Promise<JobFolder | Refused> {
  const deckRead = await readDeckFile(folder);
  if (!deckRead.ok) {
    return { status: 'refused', refusal: deckRead.issue };
  }
  const planRead = await readPlanFile(folder);
  if (!planRead.ok && planRead.issue.code !== 'file_missing') {
    return { status: 'refused', refusal: planRead.issue };
  }
  const references = deckFileReferences(deckRead.value);
  // Too many files are refused by prepareVersion, which counts them first. None is read here.
  const files = references.length > MAX_FILES ? [] : await findDeckFiles(folder, references);
  if (!Array.isArray(files)) {
    return files;
  }
  const planJson: unknown = planRead.ok ? JSON.parse(planRead.text) : null;
  return { status: 'read', deckJson: JSON.parse(deckRead.text), planJson, files };
}

// The folder as the version that would be saved, with every check that needs no database.
export async function prepareFolder(folder: string): Promise<{ status: 'ready'; prepared: PreparedVersion; job: JobFolder } | Refused> {
  const job = await readJobFolder(folder);
  if (job.status === 'refused') {
    return job;
  }
  const result = prepareVersion(job);
  return result.status === 'refused' ? result : { ...result, job };
}

// A file that is missing or has an unsafe path is left out; prepareVersion then says so.
async function findDeckFiles(folder: string, references: readonly FileReference[]): Promise<LocalFile[] | Refused> {
  const realFolder = await realpath(folder);
  const paths = new Set(references.map((reference) => reference.path).filter(isSafeRelativePath));
  const files: LocalFile[] = [];
  for (const path of paths) {
    const found = await resolveJobFile(realFolder, path);
    if (found === 'outside') {
      return refused('unsafe_file_path', `The file "${printableLine(path)}" is a link that leads outside the job folder, so it is not read.`);
    }
    if (found === 'missing') {
      continue;
    }
    const file = await readLocalFile(found.path, path);
    if ('status' in file) {
      return file;
    }
    files.push(file);
  }
  return files;
}

// `path` is the name that the document or the person gives the file at `sourcePath`.
export async function readLocalFile(sourcePath: string, path: string, kind: FileKind = PICTURE): Promise<LocalFile | Refused> {
  try {
    if (!(await stat(sourcePath)).isFile()) {
      return refused('file_unreadable', `Cannot read "${printableLine(path)}": it is not a file.`);
    }
    return { path, sourcePath, ...(await describeBytes(sourcePath, kind)) };
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    const code = fileError.code === 'ENOENT' ? 'file_missing' : 'file_unreadable';
    return refused(code, `Cannot read "${printableLine(path)}" (${fileError.code}).`);
  }
}

// In pieces, because a file may be larger than the memory.
async function describeBytes(sourcePath: string, kind: FileKind): Promise<Pick<LocalFile, 'sha256' | 'sizeBytes' | 'mediaType'>> {
  const hash = createHash('sha256');
  let firstBytes = Buffer.alloc(0);
  let sizeBytes = 0;
  for await (const piece of createReadStream(sourcePath) as AsyncIterable<Buffer>) {
    if (firstBytes.length < kind.firstBytes) {
      firstBytes = Buffer.concat([firstBytes, piece.subarray(0, kind.firstBytes)]);
    }
    hash.update(piece);
    sizeBytes += piece.length;
  }
  return { sha256: hash.digest('hex'), sizeBytes, mediaType: kind.mediaTypeOf(firstBytes, sizeBytes) };
}
