// The `code` command: from a folder of source code, either the list of files that could be shown,
// or chosen lines in the form a brief takes. It only reads the folder, never runs anything in
// it, and asks no model and no network.
import { lstat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { isPlainRelativePath, MAX_SIDE_CODE_COLUMNS, MAX_SIDE_CODE_LINES } from '../../../packages/contracts/src/brief.ts';
import { LONG_TEXT, printableLine, quoted } from '../../../packages/contracts/src/printable-text.ts';
import { fileErrorCode } from '../../media-executor/src/brief-deck/safe-file.ts';
import { isInSecretFolder, listSourceFolder } from '../../media-executor/src/source-code/list-source.ts';
import type { SourceListing } from '../../media-executor/src/source-code/list-source.ts';
import { pickCode } from '../../media-executor/src/source-code/pick-code.ts';
import type { PickedCode, PickRequest } from '../../media-executor/src/source-code/pick-code.ts';
import type { CliIo } from './cli.ts';

export const CODE_USAGE_LINE = 'Usage: npm run cli -- code <source folder> [--exclude <path>]... [--pick <file>:<first>-<last>]... [--out <file.json>]';

const PICKED_CODE_FORMAT = 'briefrender-picked-code/1';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

const MAX_FILES_SHOWN = 200;
const MAX_LEFT_OUT_SHOWN = 40;

interface CodeArguments {
  folder: string;
  excludedPaths: string[];
  picks: PickRequest[];
  outputPath: string | null;
}

// 'src/checkout.ts:10-21' or 'src/checkout.ts:10'. Null for anything else.
function parsePick(value: string): PickRequest | null {
  const match = /^(.+):(\d{1,7})(?:-(\d{1,7}))?$/.exec(value);
  if (match === null) {
    return null;
  }
  const firstLine = Number(match[2]);
  const lastLine = match[3] === undefined ? firstLine : Number(match[3]);
  return firstLine >= 1 && lastLine >= firstLine ? { path: match[1] as string, firstLine, lastLine } : null;
}

// argv is what follows 'code'. Null means bad usage.
export function parseCodeArguments(argv: string[]): CodeArguments | null {
  let parsed;
  try {
    const options = { exclude: { type: 'string', multiple: true }, pick: { type: 'string', multiple: true }, out: { type: 'string' } } as const;
    parsed = parseArgs({ args: argv, allowPositionals: true, options });
  } catch {
    return null;
  }
  const [folder] = parsed.positionals;
  const { exclude = [], pick = [], out } = parsed.values;
  if (parsed.positionals.length !== 1 || folder === undefined || folder.trim() === '' || out?.trim() === '') {
    return null;
  }
  const picks = pick.map(parsePick).filter((request) => request !== null);
  // Only picked code is written to a file.
  if (picks.length < pick.length || (out !== undefined && picks.length === 0)) {
    return null;
  }
  // 'src/old/' means the folder 'src/old'.
  const excludedPaths = exclude.map((path) => path.replace(/\/$/, ''));
  return { folder, excludedPaths, picks, outputPath: out ?? null };
}

export async function runCodeCommand(argv: string[], io: CliIo): Promise<number> {
  const args = parseCodeArguments(argv);
  if (args === null) {
    io.stderr.write(`${CODE_USAGE_LINE}\n`);
    return EXIT_USAGE;
  }
  const { folder, excludedPaths, picks, outputPath } = args;
  try {
    const problem = (await isInSecretFolder(folder)) ? 'The source folder is, or lies in, a folder that may hold secrets; choose another.' : await findExcludeProblem(folder, excludedPaths);
    if (problem !== null) {
      io.stderr.write(`${problem}\n`);
      return EXIT_FAILED;
    }
    if (picks.length === 0) {
      printListing(io, folder, await listSourceFolder(folder, excludedPaths));
      return EXIT_OK;
    }
    return await pickAll(io, folder, excludedPaths, picks, outputPath);
  } catch (error) {
    const code = fileErrorCode(error);
    if (code === null) throw error;
    io.stderr.write(`Cannot read the source folder: ${printableLine(folder, LONG_TEXT)} (${code})\n`);
    return EXIT_FAILED;
  }
}

// An --exclude with a typing mistake would leave nothing out, and nobody would notice.
async function findExcludeProblem(folder: string, excludedPaths: string[]): Promise<string | null> {
  for (const path of excludedPaths) {
    if (!isPlainRelativePath(path)) {
      return `--exclude ${quoted(path, LONG_TEXT)} is not a plain path inside the source folder.`;
    }
    try {
      await lstat(join(folder, path));
    } catch (error) {
      if (fileErrorCode(error) === null) throw error;
      return `--exclude ${quoted(path, LONG_TEXT)} names nothing in the source folder; check its spelling.`;
    }
  }
  return null;
}

// --- the list ------------------------------------------------------------------------------

function printListing(io: CliIo, folder: string, listing: SourceListing): void {
  const lines = [`Files that can be shown from ${printableLine(folder, LONG_TEXT)}: ${listing.files.length}`];
  for (const { path, bytes } of listing.files.slice(0, MAX_FILES_SHOWN)) {
    lines.push(`  ${printableLine(path, LONG_TEXT)} (${bytes} bytes)`);
  }
  lines.push(...moreLine(listing.files.length, MAX_FILES_SHOWN));
  lines.push(`Left out: ${listing.leftOut.length}`);
  for (const { path, reason } of listing.leftOut.slice(0, MAX_LEFT_OUT_SHOWN)) {
    lines.push(`  ${printableLine(path, LONG_TEXT)}: ${reason}`);
  }
  lines.push(...moreLine(listing.leftOut.length, MAX_LEFT_OUT_SHOWN));
  if (listing.isCutShort) {
    lines.push('The folder holds more than this command lists; name a folder inside it, or leave some out with --exclude.');
  }
  io.stdout.write(`${lines.join('\n')}\n`);
}

function moreLine(count: number, shownCount: number): string[] {
  return count > shownCount ? [`  and ${count - shownCount} more`] : [];
}

// --- the picked lines ----------------------------------------------------------------------

async function pickAll(io: CliIo, folder: string, excludedPaths: string[], picks: PickRequest[], outputPath: string | null): Promise<number> {
  const picked: PickedCode[] = [];
  const problems: string[] = [];
  for (const request of picks) {
    const result = await pickCode(folder, request, excludedPaths);
    if (result.status === 'picked') {
      picked.push(result.picked);
    } else {
      problems.push(result.problem);
    }
  }
  if (problems.length > 0) {
    io.stderr.write(`Cannot pick the code: ${problems.length} problem(s) found. Nothing was written.\n${problems.map((problem) => `  ${problem}\n`).join('')}`);
    return EXIT_FAILED;
  }

  const text = `${JSON.stringify({ format: PICKED_CODE_FORMAT, picked }, null, 2)}\n`;
  if (outputPath === null) {
    io.stdout.write(text);
    return EXIT_OK;
  }
  try {
    // 'wx' refuses a file that is already there, so a mistyped name replaces nothing.
    await writeFile(outputPath, text, { flag: 'wx' });
  } catch (error) {
    const code = fileErrorCode(error);
    if (code === null) throw error;
    const reason = code === 'EEXIST' ? 'is already there; choose another name' : `(${code})`;
    io.stderr.write(`Cannot write output: ${printableLine(outputPath, LONG_TEXT)} ${reason}\n`);
    return EXIT_FAILED;
  }
  // One picked item for each request, in the same order.
  for (const [index, { path, firstLine, lastLine }] of picks.entries()) {
    const fits = picked[index]?.fits ?? [];
    const place = `${printableLine(path, LONG_TEXT)}:${firstLine}-${lastLine}`;
    io.stdout.write(`${place} fits a slide of kind ${fits.join(' or ')}\n`);
    if (!fits.includes('code_beside_picture')) {
      io.stdout.write(`  Not beside a picture: only ${MAX_SIDE_CODE_LINES} lines of ${MAX_SIDE_CODE_COLUMNS} characters fit there. Pick fewer or shorter lines.\n`);
    }
  }
  io.stdout.write(`Wrote ${printableLine(outputPath, LONG_TEXT)}\n`);
  return EXIT_OK;
}
