// Reading and replacing the files the `edit` and `inspect` commands use. Every file is read
// up to a size limit, and every problem is returned as a typed issue with one plain sentence.
import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { firstProblem } from './input-problem.ts';
import { printableLine } from '../../../packages/contracts/src/printable-text.ts';
import { PLAN_FINGERPRINT_FILE, fileSystemError, planJsonPath } from './plan-files.ts';

export const MAX_OPS_FILE_BYTES = 1_000_000;
// A deck full of large charts is some tens of megabytes; a plan is far smaller.
export const MAX_JOB_FILE_BYTES = 100_000_000;

export type FileIssueCode =
  | 'file_missing'
  | 'file_unreadable'
  | 'file_too_large'
  | 'file_not_utf8'
  | 'file_invalid'
  | 'file_unwritable'
  | 'plan_too_deep'
  | 'plan_changed';

export interface FileIssue {
  code: FileIssueCode;
  message: string;
}
type Failure = { ok: false; issue: FileIssue };
export type FileRead<T> = { ok: true; value: T; text: string } | Failure;

function failure(code: FileIssueCode, message: string): Failure {
  return { ok: false, issue: { code, message } };
}

// Reads at most one byte more than allowed, so neither a huge file nor an endless one (a
// device, a pipe) can fill the memory.
export async function readText(path: string, label: string, maxBytes: number): Promise<{ ok: true; text: string } | Failure> {
  const chunks: Buffer[] = [];
  try {
    // `end` is the position of the last byte read, so this reads up to maxBytes + 1 bytes.
    for await (const chunk of createReadStream(path, { end: maxBytes })) {
      chunks.push(chunk as Buffer);
    }
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    const code = fileError.code === 'ENOENT' ? 'file_missing' : 'file_unreadable';
    return failure(code, `Cannot read ${label}: ${path} (${fileError.code})`);
  }
  const bytes = Buffer.concat(chunks);
  if (bytes.length > maxBytes) {
    return failure('file_too_large', `Cannot read ${label}: ${path} is larger than ${maxBytes / 1_000_000} MB`);
  }
  try {
    // `fatal` refuses bytes that are not UTF-8 instead of replacing them with U+FFFD, which an
    // edit would then write into the plan. A byte-order mark at the start is dropped.
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    return failure('file_not_utf8', `Cannot read ${label}: ${path} is not UTF-8 text; save it as UTF-8`);
  }
}

async function readDocument<T>(path: string, label: string, kind: string, maxBytes: number, parse: (raw: unknown) => T): Promise<FileRead<T>> {
  const read = await readText(path, label, maxBytes);
  if (!read.ok) {
    return read;
  }
  try {
    return { ok: true, value: parse(JSON.parse(read.text)), text: read.text };
  } catch (error) {
    return failure('file_invalid', `Cannot read ${label}: ${path} is not ${kind} (${firstProblem(error)})`);
  }
}

export function readDeckFile(folder: string): Promise<FileRead<Deck>> {
  return readDocument(join(folder, 'deck.json'), 'deck', 'a deck', MAX_JOB_FILE_BYTES, parseDeck);
}

export function readPlanFile(folder: string): Promise<FileRead<VideoPlan>> {
  return readDocument(planJsonPath(folder), 'plan', 'a video plan', MAX_JOB_FILE_BYTES, parseVideoPlan);
}

// The fingerprints that `plan` left beside its plan, or none (see written-plan.ts).
export async function readPlanFingerprints(folder: string): Promise<string[]> {
  const raw = await readOptionalJson(join(folder, PLAN_FINGERPRINT_FILE));
  const listed = typeof raw === 'object' && raw !== null && 'sha256' in raw && Array.isArray(raw.sha256) ? raw.sha256 : [];
  return listed.filter((item) => typeof item === 'string');
}

// Any JSON; applyPlanEdits checks its shape.
export function readOpsFile(path: string): Promise<FileRead<unknown>> {
  return readDocument(path, 'ops', 'a list of edits', MAX_OPS_FILE_BYTES, (raw) => raw);
}

// The words a person wrote for some scenes: `{ "scn_05": "The new sentence." }`.
export function readWordsFile(path: string): Promise<FileRead<Record<string, string>>> {
  const parse = (raw: unknown) => z.record(z.string(), z.string()).parse(raw);
  return readDocument(path, 'words', 'an object of scene ids and texts', MAX_OPS_FILE_BYTES, parse);
}

// Another file of the job folder, as JSON; null when it is missing or cannot be read. For files
// that only add information, so a broken one is no reason to refuse.
export async function readOptionalJson(path: string): Promise<unknown> {
  const read = await readDocument(path, 'file', 'JSON', MAX_JOB_FILE_BYTES, (raw) => raw);
  return read.ok ? read.value : null;
}

// The plan as the text of plan.json. JSON.stringify throws a RangeError on lists nested
// thousands deep, which a plan or an op can carry in unknown keys.
export function planFileText(plan: VideoPlan): { ok: true; text: string } | Failure {
  try {
    return { ok: true, text: `${JSON.stringify(plan, null, 2)}\n` };
  } catch (error) {
    if (error instanceof RangeError) {
      return failure('plan_too_deep', 'Cannot edit: the plan or an op holds lists nested too deeply to write. Nothing was changed.');
    }
    throw error;
  }
}

// Replaces plan.json, unless it no longer holds `expectedText`. The new plan is written in
// full under a temporary name first, so the check and the rename are next to each other and a
// reader never sees half a file. The caller holds the plan lock, which keeps other commands
// out; the check is for programs that do not know the lock, such as a text editor.
// Returns the issue that says why it was not replaced, or null.
export async function replacePlanFile(folder: string, expectedText: string, newText: string): Promise<FileIssue | null> {
  const path = planJsonPath(folder);
  const temporaryPath = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    // The new file gets the permissions of the old one. It starts readable by its owner only,
    // so a private plan is never open to others, not even for a moment.
    const { mode } = await stat(path);
    await writeFile(temporaryPath, newText, { mode: 0o600 });
    await chmod(temporaryPath, mode & 0o777);
    const current = await readText(path, 'plan', MAX_JOB_FILE_BYTES);
    if (!current.ok || current.text !== expectedText) {
      const message = `${path} was changed by another program during this edit, so it was not replaced; read the plan again and redo the edit.`;
      return { code: 'plan_changed', message };
    }
    await rename(temporaryPath, path);
    return null;
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    return { code: 'file_unwritable', message: `Cannot write output: ${path} (${fileError.code})` };
  } finally {
    await rm(temporaryPath, { force: true });
  }
}
