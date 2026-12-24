// Reading and replacing the files the `edit` and `inspect` commands use. Every file is read
// up to a size limit, and every problem is returned as one plain sentence.
import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { printableLine } from '../../orchestrator/director/printable-text.ts';
import { fileSystemError, planJsonPath } from './plan-files.ts';

export const MAX_OPS_FILE_BYTES = 1_000_000;
// A deck full of large charts is some tens of megabytes; a plan is far smaller.
export const MAX_JOB_FILE_BYTES = 100_000_000;

// `isMissing` is true only when there is no such file.
export interface FileProblem {
  problem: string;
  isMissing: boolean;
}
export type FileRead<T> = { ok: true; value: T; text: string } | ({ ok: false } & FileProblem);

function failure(problem: string, isMissing = false): { ok: false } & FileProblem {
  return { ok: false, problem, isMissing };
}

// Reads at most one byte more than allowed, so neither a huge file nor an endless one (a
// device, a pipe) can fill the memory.
async function readText(path: string, label: string, maxBytes: number): Promise<{ ok: true; text: string } | ({ ok: false } & FileProblem)> {
  const chunks: Buffer[] = [];
  try {
    // `end` is the position of the last byte read, so this reads up to maxBytes + 1 bytes.
    for await (const chunk of createReadStream(path, { end: maxBytes })) {
      chunks.push(chunk as Buffer);
    }
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    return failure(`Cannot read ${label}: ${path} (${fileError.code})`, fileError.code === 'ENOENT');
  }
  const bytes = Buffer.concat(chunks);
  if (bytes.length > maxBytes) {
    return failure(`Cannot read ${label}: ${path} is larger than ${maxBytes / 1_000_000} MB`);
  }
  return { ok: true, text: bytes.toString('utf8') };
}

// The first problem in one line. A key in the file can be any text, so the path is escaped.
function firstProblem(error: unknown): string {
  if (error instanceof z.ZodError) {
    const issue = error.issues[0];
    const issuePath = printableLine(issue?.path.join('.') ?? '');
    return `${issuePath === '' ? '(top level)' : issuePath}: ${printableLine(issue?.message ?? 'invalid')}`;
  }
  if (error instanceof SyntaxError) {
    return 'not valid JSON';
  }
  return error instanceof Error ? printableLine(error.message) : 'unreadable';
}

async function readDocument<T>(path: string, label: string, kind: string, maxBytes: number, parse: (raw: unknown) => T): Promise<FileRead<T>> {
  const read = await readText(path, label, maxBytes);
  if (!read.ok) {
    return read;
  }
  try {
    return { ok: true, value: parse(JSON.parse(read.text)), text: read.text };
  } catch (error) {
    return failure(`Cannot read ${label}: ${path} is not ${kind} (${firstProblem(error)})`);
  }
}

export function readDeckFile(folder: string): Promise<FileRead<Deck>> {
  return readDocument(join(folder, 'deck.json'), 'deck', 'a deck', MAX_JOB_FILE_BYTES, parseDeck);
}

export function readPlanFile(folder: string): Promise<FileRead<VideoPlan>> {
  return readDocument(planJsonPath(folder), 'plan', 'a video plan', MAX_JOB_FILE_BYTES, parseVideoPlan);
}

// Any JSON; applyPlanEdits checks its shape.
export function readOpsFile(path: string): Promise<FileRead<unknown>> {
  return readDocument(path, 'ops', 'a list of edits', MAX_OPS_FILE_BYTES, (raw) => raw);
}

// Replaces plan.json, unless it no longer holds `expectedText`. The new plan is written in
// full under a temporary name first, so the check and the rename are next to each other and a
// reader never sees half a file. Another program that writes in the instant between the two
// would still be overwritten: a plain file has no "replace if unchanged".
// Returns the sentence that says why it was not replaced, or null.
export async function replacePlanFile(folder: string, expectedText: string, newText: string): Promise<string | null> {
  const path = planJsonPath(folder);
  const temporaryPath = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(temporaryPath, newText);
    const current = await readText(path, 'plan', MAX_JOB_FILE_BYTES);
    if (!current.ok || current.text !== expectedText) {
      return `${path} was changed by another program during this edit, so it was not replaced; read the plan again and redo the edit.`;
    }
    await rename(temporaryPath, path);
    return null;
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    return `Cannot write output: ${path} (${fileError.code})`;
  } finally {
    await rm(temporaryPath, { force: true });
  }
}
