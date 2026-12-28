// The `brief` command: a brief (and optionally a brand) -> a job folder with deck.json, whose
// slides `render` draws, and the pictures it uses (the brand's logo, and those the brief names) in
// assets/. `plan` and `render` read the folder
// like one that `decompose` made. Everything is read, checked and built in memory first; a
// refusal writes nothing.
import { randomBytes } from 'node:crypto';
import { copyFile, lstat, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import type { BigIntStats } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { MAX_BRIEF_BYTES, readBrief } from '../../../packages/contracts/src/brief.ts';
import { DEFAULT_BRAND, loadBrand } from '../../media-executor/src/brief-deck/brand.ts';
import { loadBriefPictures } from '../../media-executor/src/brief-deck/brief-pictures.ts';
import type { AnyDeckIssue } from '../../media-executor/src/brief-deck/deck-issues.ts';
import { deckJsonText, makeDeck } from '../../media-executor/src/brief-deck/make-deck.ts';
import { fileErrorCode, readFileSafely } from '../../media-executor/src/brief-deck/safe-file.ts';
import type { CliIo } from './cli.ts';

export const BRIEF_USAGE_LINE = 'Usage: npm run cli -- brief <brief.json> --out <folder> [--brand <brand.json>]';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

const MAX_PRINTED_ISSUES = 20;

interface BriefArguments {
  briefPath: string;
  folder: string;
  brandPath: string | null;
}

// argv is what follows 'brief'. A blank path or an unknown option is bad usage (null).
export function parseBriefArguments(argv: string[]): BriefArguments | null {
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
  if (out === undefined || out.trim() === '' || brand?.trim() === '') {
    return null;
  }
  return { briefPath, folder: out, brandPath: brand ?? null };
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

// --- may the output be written? ------------------------------------------------------------

interface OutputFile {
  path: string;
  content: Uint8Array | string;
}

// The file or folder a path leads to, links followed, or null when there is none. (A bigint
// `ino` is exact; as a number, two large ones could look equal.)
async function fileAt(path: string): Promise<BigIntStats | null> {
  try {
    return await stat(path, { bigint: true });
  } catch (error) {
    const code = fileErrorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
}

// Two paths can be spelled differently and still be one file: the output folder may be a link
// to the brief's own folder. So the files themselves are compared (device and file number).
async function outputThatIsAnInput(outputPaths: string[], inputPaths: string[]): Promise<string | null> {
  const inputs = await Promise.all(inputPaths.map(fileAt));
  for (const outputPath of outputPaths) {
    const existing = await fileAt(outputPath);
    const isInput = existing !== null && inputs.some((input) => input !== null && input.dev === existing.dev && input.ino === existing.ino);
    if (isInput) {
      return outputPath;
    }
  }
  return null;
}

// `render` reads pictures only from inside the job folder, so no picture is written through a
// link that leads out of it.
async function assetsLeadOutside(folder: string): Promise<boolean> {
  const assetsPath = join(folder, 'assets');
  try {
    if (!(await lstat(assetsPath)).isSymbolicLink()) return false;
  } catch {
    return false; // there is no assets folder yet
  }
  try {
    return !(await realpath(assetsPath)).startsWith((await realpath(folder)) + sep);
  } catch {
    return true; // a link that leads nowhere
  }
}

// The rule: when a deck.json has a plan.json beside it, it is replaced only if both are from this
// same brief with the same pictures of an app. Otherwise the plan would not fit, or, after an
// update that stopped halfway, deck.previous.json would be written over while it is the only copy
// of the slides that the plan is about. (Without a plan, deck.json is always replaced, and a
// different one is kept as deck.previous.json.) Gives the reason not to replace it, or null.
async function planInTheWay(folder: string, deckId: string): Promise<string | null> {
  const [deckPath, planPath] = [join(folder, 'deck.json'), join(folder, 'plan.json')];
  if ((await fileAt(planPath)) === null || (await fileAt(deckPath)) === null) {
    return null;
  }
  const plannedId = await textFieldIn(planPath, 'deck_id');
  if (plannedId === null) {
    return `${planPath} cannot be read as a plan; choose another folder`;
  }
  const currentId = await textFieldIn(deckPath, 'id');
  if (currentId === null) {
    return `${deckPath} cannot be read as a deck, and there is a plan beside it; correct that file, or choose another folder`;
  }
  if (currentId !== plannedId) {
    // Only the deck is ever copied back, so this advice cannot cost anybody the words in the plan.
    const isKeptDeckOfPlan = (await textFieldIn(join(folder, 'deck.previous.json'), 'id')) === plannedId;
    const advice = isKeptDeckOfPlan ? 'deck.previous.json is the deck of that plan: copy it over deck.json, or choose another folder' : 'choose another folder';
    return `the deck.json and plan.json in ${folder} do not belong together; ${advice}`;
  }
  if (plannedId !== deckId) {
    return `${folder} holds a plan for another deck; choose another folder for a new video. If that video was made from an earlier version of this brief, with the same number of slides and points, the update command can take the change into it`;
  }
  return null;
}

// Null when the file is not a JSON object with a text under that name.
async function textFieldIn(path: string, name: string): Promise<string | null> {
  // Reading a named pipe would wait for a writer.
  if ((await fileAt(path))?.isFile() !== true) {
    return null;
  }
  try {
    const content = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown> | null;
    const value = content?.[name];
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

// Whether writing `deckText` would lose a deck.json with other content, such as hand edits.
async function replacesAnotherDeck(deckPath: string, deckText: string): Promise<boolean> {
  const existing = await fileAt(deckPath);
  if (existing === null) {
    return false;
  }
  const newBytes = Buffer.from(deckText);
  // The size is compared first, so a file of another size, however large, is never read.
  return existing.size !== BigInt(newBytes.length) || !newBytes.equals(await readFile(deckPath));
}

// Why nothing may be written, or null.
async function outputProblem(folder: string, outputPaths: string[], inputPaths: string[], deckId: string): Promise<string | null> {
  const existingFolder = await fileAt(folder);
  if (existingFolder !== null && !existingFolder.isDirectory()) {
    return `${folder} is not a folder`;
  }
  const replacedInput = await outputThatIsAnInput(outputPaths, inputPaths);
  if (replacedInput !== null) {
    return `${replacedInput} would replace an input file; choose another folder`;
  }
  // Checked before anything reads deck.json: reading a named pipe would wait for a writer.
  const deckPath = join(folder, 'deck.json');
  const existingDeck = await fileAt(deckPath);
  if (existingDeck !== null && !existingDeck.isFile()) {
    return `${deckPath} is not an ordinary file`;
  }
  if (outputPaths.length > 1 && (await assetsLeadOutside(folder))) {
    return `${join(folder, 'assets')} is a link that leads out of the folder`;
  }
  return planInTheWay(folder, deckId);
}

// Fills a temporary file and renames it to `path`, so a reader never sees half a file.
async function replaceAtomically(path: string, fill: (temporaryPath: string) => Promise<void>): Promise<void> {
  const temporaryPath = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await fill(temporaryPath);
    await rename(temporaryPath, path);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

async function writeAtomically(file: OutputFile): Promise<void> {
  await mkdir(dirname(file.path), { recursive: true });
  await replaceAtomically(file.path, (temporaryPath) => writeFile(temporaryPath, file.content, { flag: 'wx' }));
}

// --- the command ---------------------------------------------------------------------------

export async function runBriefCommand(argv: string[], io: CliIo): Promise<number> {
  const args = parseBriefArguments(argv);
  if (args === null) {
    io.stderr.write(`${BRIEF_USAGE_LINE}\n`);
    return EXIT_USAGE;
  }

  // 1. The brief.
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

  // 2. The brand.
  let brand = DEFAULT_BRAND;
  const inputPaths = [args.briefPath];
  if (args.brandPath !== null) {
    const brandLoading = await loadBrand(args.brandPath);
    if (brandLoading.status === 'refused') {
      return printRefusal(io, brandLoading.issues);
    }
    brand = brandLoading.brand;
    inputPaths.push(...brandLoading.inputPaths);
  }

  // 3. The pictures the slides name.
  const { brief } = briefReading;
  const pictureLoading = await loadBriefPictures(brief, args.briefPath);
  if (pictureLoading.status === 'refused') {
    return printRefusal(io, pictureLoading.issues);
  }
  const { pictures } = pictureLoading;
  inputPaths.push(...pictureLoading.inputPaths);

  // 4. The deck, in memory.
  const made = makeDeck({ brief, briefBytes: briefFile.bytes, briefFileName: basename(args.briefPath), brand, pictures });
  if (made.status === 'refused') {
    return printRefusal(io, made.issues);
  }

  // 5. The files. The pictures come first, so deck.json never names one that is not there.
  // The logo can be one of them.
  const { logoFile } = made;
  const pictureFiles = logoFile === null ? made.pictureFiles : [logoFile, ...made.pictureFiles.filter((file) => file.path !== logoFile.path)];
  const outputs: OutputFile[] = pictureFiles.map((file) => ({ path: join(args.folder, file.path), content: file.png }));
  const deckPath = join(args.folder, 'deck.json');
  const previousDeckPath = join(args.folder, 'deck.previous.json');
  const deckText = deckJsonText(made.deck);
  outputs.push({ path: deckPath, content: deckText });
  let keepsPreviousDeck = false;
  try {
    const problem = await outputProblem(args.folder, outputs.map((output) => output.path), inputPaths, made.deck.id);
    if (problem !== null) {
      return printWriteFailure(io, `${problem}. Nothing was written.`);
    }
    keepsPreviousDeck = await replacesAnotherDeck(deckPath, deckText);
    if (keepsPreviousDeck && (await outputThatIsAnInput([previousDeckPath], inputPaths)) !== null) {
      return printWriteFailure(io, `${previousDeckPath} would replace an input file; choose another folder. Nothing was written.`);
    }
    // The backup comes before every other file: when it fails, nothing has been replaced.
    if (keepsPreviousDeck) {
      await replaceAtomically(previousDeckPath, (temporaryPath) => copyFile(deckPath, temporaryPath));
    }
    for (const output of outputs) {
      await writeAtomically(output);
    }
  } catch (error) {
    const code = fileErrorCode(error);
    if (code === null) throw error;
    return printWriteFailure(io, `${args.folder} (${code})`);
  }
  io.stdout.write(`Deck ${made.deck.id}: ${brief.slides.length} slides, ${brief.facts.length} facts\n`);
  if (keepsPreviousDeck) {
    io.stdout.write(`Kept the deck.json that was there, which was different, as ${previousDeckPath}\n`);
  }
  io.stdout.write(outputs.map((output) => `Wrote ${output.path}\n`).join(''));
  return EXIT_OK;
}
