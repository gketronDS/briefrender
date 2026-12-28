// Copies chosen lines of one file into the form a brief takes: a fact that names the file and
// the lines, and a code block that cites it. The lines are data: nothing here runs them.
import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { CodeSchema, FactSchema, isPlainRelativePath, SideCodeSchema } from '../../../../packages/contracts/src/brief.ts';
import type { Fact } from '../../../../packages/contracts/src/brief.ts';
import { quoted } from '../../../../packages/contracts/src/printable-text.ts';
import { fileErrorCode, readFileSafely, readingProblem } from '../brief-deck/safe-file.ts';
import { reasonToLeaveOut } from './left-out.ts';
import { findSecrets } from './secret-text.ts';

export interface PickRequest {
  path: string;
  // Counted from 1, both included.
  firstLine: number;
  lastLine: number;
}

export interface PickedCode {
  fact: Fact;
  code: { text: string; fact_ids: string[] };
  // Of the whole file as it was read, so that a later change can be noticed.
  file_sha256: string;
  // The kinds of slide whose code block has room for it.
  fits: ('code' | 'code_beside_picture')[];
}

export type PickResult = { status: 'picked'; picked: PickedCode } | { status: 'refused'; problem: string };

const MAX_FILE_BYTES = 2_000_000;

export async function pickCode(folder: string, request: PickRequest, excludedPaths: readonly string[]): Promise<PickResult> {
  const { path, firstLine, lastLine } = request;
  const refused = (problem: string): PickResult => ({ status: 'refused', problem: `${quoted(path)} ${problem}.` });

  // 1. May the file be read? Judged by its name first, so a refused file is never opened.
  if (!isPlainRelativePath(path)) {
    return refused('is not a plain path inside the source folder (no "..", no backslash, not absolute)');
  }
  const reason = reasonToLeaveOut(path, excludedPaths);
  if (reason !== null) {
    return refused(`is left out: ${reason}`);
  }
  const fullPath = join(folder, path);
  try {
    // The folder itself may be reached through a link (the user chose it); nothing below it may.
    if ((await realpath(fullPath)) !== join(await realpath(folder), path)) {
      return refused('is reached through a symbolic link; name the file itself, spelled as it is on disk');
    }
  } catch (error) {
    const errorCode = fileErrorCode(error);
    if (errorCode === null) throw error;
    return refused(`cannot be read (${errorCode})`);
  }
  const reading = await readFileSafely(fullPath, { maxBytes: MAX_FILE_BYTES, refuseSymlink: true });
  if (reading.status === 'failed') {
    return refused(readingProblem(reading, '2 MB'));
  }

  // 2. The lines.
  const fileLines = textLines(reading.bytes);
  if (fileLines === null) {
    return refused('is not a text file in UTF-8');
  }
  if (lastLine > fileLines.length) {
    return refused(`has only ${fileLines.length} lines, so there is no line ${lastLine}`);
  }
  const lines = fileLines.slice(firstLine - 1, lastLine);

  // 3. The form a brief takes. The brief's own rules say whether it fits a slide.
  const text = withoutSharedIndent(lines.map((line) => line.replaceAll('\t', '  ').trimEnd())).join('\n');
  const fact: Fact = {
    id: factIdOf(request),
    statement: firstLine === lastLine ? `The code on line ${firstLine} of the file.` : `The code on lines ${firstLine} to ${lastLine} of the file.`,
    source: { kind: 'file', path, lines: [firstLine, lastLine] },
  };
  const factProblem = FactSchema.safeParse(fact).error?.issues[0]?.message;
  if (factProblem !== undefined) {
    return refused(`has a path that a brief cannot hold (${factProblem})`);
  }
  const code = { text, fact_ids: [fact.id] };
  const asCode = CodeSchema.safeParse(code);
  const asSideCode = SideCodeSchema.safeParse(code);
  if (!asCode.success && !asSideCode.success) {
    const problem = asCode.error.issues[0]?.message ?? 'unknown problem';
    return refused(`lines ${firstLine} to ${lastLine} do not fit on a slide: ${problem}`);
  }
  // 4. Searched only now, when the lines are known to be few and short.
  const secrets = findSecrets(lines);
  if (secrets.length > 0) {
    const places = secrets.map(({ line, name }) => `line ${firstLine + line - 1} looks like it holds ${name}`);
    return refused(`cannot be shown: ${places.join('; ')}. Pick other lines`);
  }
  const fits: PickedCode['fits'] = [];
  if (asCode.success) fits.push('code');
  if (asSideCode.success) fits.push('code_beside_picture');
  return { status: 'picked', picked: { fact, code, file_sha256: sha256Hex(reading.bytes), fits } };
}

// Null for a file that is not text.
function textLines(bytes: Uint8Array): string[] | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (text.includes('\0')) {
      return null;
    }
    const lines = text.split(/\r\n|\n|\r/);
    // A file that ends with a line break has no line after it.
    return lines.at(-1) === '' ? lines.slice(0, -1) : lines;
  } catch {
    return null;
  }
}

// Lines from inside a function start far to the right; what they share is not worth the room.
function withoutSharedIndent(lines: string[]): string[] {
  const indents = lines.filter((line) => line !== '').map((line) => line.length - line.trimStart().length);
  const shared = Math.min(...indents);
  return Number.isFinite(shared) ? lines.map((line) => line.slice(shared)) : lines;
}

// The same file and lines always give the same id, so a brief that is made again keeps it.
function factIdOf({ path, firstLine, lastLine }: PickRequest): string {
  return `f_code_${sha256Hex(`${path}:${firstLine}-${lastLine}`).slice(0, 12)}`;
}

function sha256Hex(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}
