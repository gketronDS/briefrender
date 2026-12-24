// The `deck` command: a brief (and optionally a brand) -> a .pptx that `decompose` reads, and
// deck-facts.json beside it, which records the facts behind each text on each slide.
// Everything is read, checked and built in memory first; a refused brief writes nothing.
import { randomBytes } from 'node:crypto';
import { rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { MAX_BRIEF_BYTES, readBrief } from '../../../packages/contracts/src/brief.ts';
import { DEFAULT_BRAND, loadBrand } from '../../media-executor/src/deck-writer/brand.ts';
import type { Brand } from '../../media-executor/src/deck-writer/brand.ts';
import type { AnyDeckIssue } from '../../media-executor/src/deck-writer/deck-issues.ts';
import { fileErrorCode, readFileSafely } from '../../media-executor/src/deck-writer/safe-file.ts';
import { writeDeck } from '../../media-executor/src/deck-writer/write-deck.ts';
import type { CliIo } from './cli.ts';

export const DECK_USAGE_LINE = 'Usage: npm run cli -- deck <brief.json> --out <deck.pptx> [--brand <brand.json>]';

export const DECK_FACTS_FILE = 'deck-facts.json';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

const MAX_PRINTED_ISSUES = 20;

interface DeckArguments {
  briefPath: string;
  outPath: string;
  brandPath: string | null;
}

// argv is what follows 'deck'. A blank path, an --out that is not a .pptx or an unknown
// option is bad usage (null).
export function parseDeckArguments(argv: string[]): DeckArguments | null {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { out: { type: 'string' }, brand: { type: 'string' } } });
  } catch {
    return null;
  }
  const [briefPath] = parsed.positionals;
  const { out, brand } = parsed.values;
  if (parsed.positionals.length !== 1 || briefPath === undefined || briefPath.trim() === '') {
    return null;
  }
  if (out === undefined || !out.toLowerCase().endsWith('.pptx') || brand?.trim() === '') {
    return null;
  }
  return { briefPath, outPath: out, brandPath: brand ?? null };
}

function printRefusal(io: CliIo, issues: AnyDeckIssue[]): number {
  io.stderr.write(`Cannot make a deck: ${issues.length} problem(s) found. Nothing was written.\n`);
  for (const issue of issues.slice(0, MAX_PRINTED_ISSUES)) {
    io.stderr.write(`  ${issue.message} (${issue.code})\n`);
  }
  if (issues.length > MAX_PRINTED_ISSUES) {
    io.stderr.write(`  and ${issues.length - MAX_PRINTED_ISSUES} more\n`);
  }
  return EXIT_FAILED;
}

function printWriteFailure(io: CliIo, problem: string): number {
  io.stderr.write(`Cannot write output: ${problem}\n`);
  return EXIT_FAILED;
}

async function isFolder(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

// Both files are written in full under temporary names before either gets its real name, so a
// full disk leaves the earlier pair as it was. If the process stops between the two renames,
// the hash inside deck-facts.json no longer matches the deck and linkFactsToDeck says so.
async function writeBoth(files: { path: string; content: Uint8Array | string }[]): Promise<void> {
  const suffix = `.${randomBytes(6).toString('hex')}.tmp`;
  try {
    for (const file of files) {
      await writeFile(file.path + suffix, file.content);
    }
    for (const file of files) {
      await rename(file.path + suffix, file.path);
    }
  } finally {
    for (const file of files) {
      await rm(file.path + suffix, { force: true });
    }
  }
}

export async function runDeckCommand(argv: string[], io: CliIo): Promise<number> {
  const args = parseDeckArguments(argv);
  if (args === null) {
    io.stderr.write(`${DECK_USAGE_LINE}\n`);
    return EXIT_USAGE;
  }

  // 1. Where the output goes.
  const outFolder = dirname(args.outPath);
  const factsPath = join(outFolder, DECK_FACTS_FILE);
  if (!(await isFolder(outFolder))) {
    return printWriteFailure(io, `the folder ${outFolder} does not exist`);
  }
  const inputPaths = [args.briefPath, args.brandPath ?? args.briefPath].map((path) => resolve(path));
  for (const outputPath of [args.outPath, factsPath]) {
    if (inputPaths.includes(resolve(outputPath))) {
      return printWriteFailure(io, `${outputPath} would replace an input file; choose another folder or name`);
    }
  }

  // 2. The brief.
  const briefFile = await readFileSafely(args.briefPath, { maxBytes: MAX_BRIEF_BYTES });
  if (briefFile.status === 'failed' && briefFile.reason !== 'too_large') {
    const { reason } = briefFile;
    const problem = reason === 'not_a_file' ? 'is not an ordinary file' : `(${reason.errorCode})`;
    io.stderr.write(`Cannot read brief: ${args.briefPath} ${problem}\n`);
    return EXIT_FAILED;
  }
  if (briefFile.status === 'failed') {
    return printRefusal(io, [{ code: 'brief_too_large', message: `The brief is larger than ${MAX_BRIEF_BYTES / 1_000_000} MB.` }]);
  }
  const briefReading = readBrief(briefFile.bytes);
  if (briefReading.status === 'refused') {
    return printRefusal(io, briefReading.issues);
  }

  // 3. The brand.
  let brand: Brand = DEFAULT_BRAND;
  if (args.brandPath !== null) {
    const brandLoading = await loadBrand(args.brandPath);
    if (brandLoading.status === 'refused') {
      return printRefusal(io, brandLoading.issues);
    }
    brand = brandLoading.brand;
  }

  // 4. The deck, in memory, and then on disk.
  const { brief } = briefReading;
  const written = writeDeck({ brief, briefBytes: briefFile.bytes, brand });
  if (written.status === 'refused') {
    return printRefusal(io, written.issues);
  }
  try {
    const factsText = JSON.stringify(written.facts, null, 2) + '\n';
    await writeBoth([{ path: args.outPath, content: written.pptx }, { path: factsPath, content: factsText }]);
  } catch (error) {
    const code = fileErrorCode(error);
    if (code === null) throw error;
    return printWriteFailure(io, `${args.outPath} (${code})`);
  }
  io.stdout.write(`Deck: ${brief.slides.length} slides, ${brief.facts.length} facts\n`);
  io.stdout.write(`Wrote ${args.outPath}\nWrote ${factsPath}\n`);
  return EXIT_OK;
}
