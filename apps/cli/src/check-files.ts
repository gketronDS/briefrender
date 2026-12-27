// Reading and writing the files of the `check` command, with one plain sentence for every
// file that cannot be used.
import { randomBytes } from 'node:crypto';
import { chmod, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { fileSystemError } from './plan-files.ts';

// A deck.json or plan.json of a real deck is a few megabytes at most: pictures are files of
// their own. Reading a file as JSON takes many times its size in memory.
export const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const MAX_INPUT_MEGABYTES = MAX_INPUT_BYTES / (1024 * 1024);
// Deeper than any real file. It keeps the recursive steps after it (writing the JSON back,
// naming a nested label) from running out of stack.
const MAX_JSON_DEPTH = 100;
// Objects, lists, texts and numbers together. The most evidence a plan can hold is about
// 160,000 values. The schema reports every wrong one, so millions could use up the memory.
const MAX_JSON_VALUES = 300_000;

export type InputFileCode = 'file_unreadable' | 'file_too_large' | 'file_invalid';

export interface InputFileIssue {
  code: InputFileCode;
  message: string;
}

export interface InputFile<T> {
  // The file as it was read, the JSON in it, and the checked value read from that.
  bytes: Buffer;
  raw: unknown;
  value: T;
}

const MAX_SHOWN_CHARACTERS = 300;
// Line breaks, control characters, the invisible marks that reorder or hide text, halves of
// a character pair, and the four Hangul fillers, which count as letters but show nothing.
const INVISIBLE_CHARACTER = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\u115f\u1160\u3164\uffa0]/gu;

// Text from an input file made safe to print on one line of a terminal: cut to a readable
// length, with every invisible character written as an escape.
export function safeText(text: string): string {
  const isCut = text.length > MAX_SHOWN_CHARACTERS;
  const shown = isCut ? `${text.slice(0, MAX_SHOWN_CHARACTERS)}...` : text;
  return shown.replace(INVISIBLE_CHARACTER, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return `\\u{${codePoint.toString(16)}}`;
  });
}

// Reads one JSON input. `label` is 'deck' or 'plan', and `kind` completes "is not ...".
export async function readInputFile<T>(
  path: string,
  label: string,
  kind: string,
  parse: (raw: unknown) => T,
  options: { willBeWrittenBack: boolean },
): Promise<InputFile<T> | { issue: InputFileIssue }> {
  let bytes: Buffer;
  try {
    const status = await stat(path);
    if (!status.isFile()) {
      return { issue: { code: 'file_unreadable', message: `Cannot read ${label}: ${path} is not a file` } };
    }
    if (status.size > MAX_INPUT_BYTES) {
      const message = `Cannot read ${label}: ${path} is larger than ${MAX_INPUT_MEGABYTES} MB`;
      return { issue: { code: 'file_too_large', message } };
    }
    bytes = await readFile(path);
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    return { issue: { code: 'file_unreadable', message: `Cannot read ${label}: ${path} (${fileError.code})` } };
  }

  const invalid = (problem: string): { issue: InputFileIssue } => {
    return { issue: { code: 'file_invalid', message: `Cannot read ${label}: ${path} is not ${kind} (${problem})` } };
  };
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString('utf8'));
  } catch {
    return invalid('not valid JSON');
  }
  const valueProblem = findUnusableValue(raw);
  if (valueProblem !== null) {
    return invalid(valueProblem);
  }
  const unsafeInteger = options.willBeWrittenBack ? findUnsafeInteger(raw) : null;
  if (unsafeInteger !== null) {
    const message =
      `Cannot read ${label}: ${path} holds the whole number ${unsafeInteger}; past ${Number.MAX_SAFE_INTEGER}, ` +
      'check cannot tell whether a whole number was read exactly, and writing it back could change its digits';
    return { issue: { code: 'file_invalid', message } };
  }
  try {
    return { bytes, raw, value: parse(raw) };
  } catch (error) {
    return invalid(safeText(firstProblem(error)));
  }
}

// What JSON.parse accepts and the steps after it cannot handle: too many values, extreme
// nesting, and a number such as 1e999, which is read as Infinity and written as null.
function findUnusableValue(raw: unknown): string | null {
  let currentLevel: unknown[] = [raw];
  let valueCount = 1;
  for (let depth = 0; currentLevel.length > 0; depth += 1) {
    if (depth > MAX_JSON_DEPTH) {
      return `nested more than ${MAX_JSON_DEPTH} levels deep`;
    }
    const nextLevel: unknown[] = [];
    for (const value of currentLevel) {
      if (typeof value === 'number' && !Number.isFinite(value)) {
        return 'it holds a number that is too large';
      }
      if (typeof value === 'object' && value !== null) {
        for (const member of Object.values(value)) {
          nextLevel.push(member);
        }
        if (valueCount + nextLevel.length > MAX_JSON_VALUES) {
          return `it holds more than ${MAX_JSON_VALUES} values`;
        }
      }
    }
    valueCount += nextLevel.length;
    currentLevel = nextLevel;
  }
  return null;
}

// The first whole number beyond 9,007,199,254,740,991, or null. Some of these can be held
// exactly (1e22, for one) and the others are rounded by JSON.parse, which does not say so. All
// are refused, because writing a rounded one back would change its last digits.
// Call it after findUnusableValue, which has bounded the nesting.
function findUnsafeInteger(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && !Number.isSafeInteger(value) ? value : null;
  }
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  for (const member of Object.values(value)) {
    const found = findUnsafeInteger(member);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

// The first schema problem, as 'scenes.0.duration: <message>'.
function firstProblem(error: unknown): string {
  if (error instanceof z.ZodError) {
    const firstIssue = error.issues[0];
    const issuePath = firstIssue?.path.join('.') ?? '';
    return `${issuePath === '' ? '(top level)' : issuePath}: ${firstIssue?.message ?? 'invalid'}`;
  }
  return error instanceof Error ? error.message : 'unreadable';
}

// Why readInputFile would refuse a file with this JSON, written as `text`, or null when it
// would read it. For a file that is about to be written.
export function findRereadProblem(json: unknown, text: string): string | null {
  if (Buffer.byteLength(text) > MAX_INPUT_BYTES) {
    return `it is larger than ${MAX_INPUT_MEGABYTES} MB`;
  }
  return findUnusableValue(json);
}

// Written under a temporary name and renamed, so a reader never sees half a file and a
// failed write leaves the earlier file whole. The new file gets the permissions of the one it
// replaces; until then only the owner can read it.
//
// Returns false, and replaces nothing, when the file no longer holds `expectedBytes`: another
// program, such as a text editor, saved it meanwhile. The new file is complete before that is
// looked at, so only a save in the instant between the look and the rename can still be lost.
export async function replaceTextFile(path: string, expectedBytes: Buffer, newText: string): Promise<boolean> {
  const temporaryPath = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    const permissionBits = (await stat(path)).mode & 0o777;
    await writeFile(temporaryPath, newText, { flag: 'wx', mode: 0o600 });
    await chmod(temporaryPath, permissionBits);
    if (!(await stillHolds(path, expectedBytes))) {
      return false;
    }
    await rename(temporaryPath, path);
    return true;
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

// The expected bytes came from a file within the size limit, so a larger one is not read. Bytes
// are compared, not text: different bytes that are not valid text are read as the same character.
async function stillHolds(path: string, expectedBytes: Buffer): Promise<boolean> {
  const status = await stat(path);
  if (!status.isFile() || status.size > MAX_INPUT_BYTES) {
    return false;
  }
  return (await readFile(path)).equals(expectedBytes);
}
