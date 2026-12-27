// One picture per slide, 1920 pixels wide: LibreOffice turns the deck into a
// PDF, then pdftoppm turns each PDF page into a PNG. This is a stage of its
// own with a typed result. When a program is missing or fails, the result says
// so; there is never a substitute picture (design decision 5).
//
// The deck is untrusted input. The only things handed to a program on its
// command line are paths created here, inside a fresh temporary folder;
// nothing named by the deck reaches the command line. Programs run through
// `execFile` (no shell) with a timeout.
//
// LibreOffice, however, opens the deck as it is, so the deck's own content
// (a picture linked rather than embedded, inside a group, a fill or a
// background) can make it read local files and possibly reach the network.
// A setting written into the run's own profile (LIBREOFFICE_SETTINGS_XCU)
// blocks links to outside content, which narrows this but does not remove
// it. This stage is not a sandbox: only use it on decks you trust, for now.
import { execFile } from 'node:child_process';
import type { ExecFileException } from 'node:child_process';
import { access, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AssetRef } from '../../../packages/contracts/src/deck.ts';
import { storeAsset } from './pptx/assets.ts';
import { programSearchPath } from './program-search-path.ts';

export const SLIDE_IMAGE_WIDTH_PX = 1920;
// The reference gives LibreOffice 120 seconds (dp:33); pdftoppm gets the same.
export const SOFFICE_TIMEOUT_MS = 120_000;
export const PDFTOPPM_TIMEOUT_MS = 120_000;

export type SlideImagesUnavailableReason =
  | 'soffice_missing'
  | 'soffice_failed'
  | 'pdftoppm_missing'
  | 'pdftoppm_failed'
  | 'page_count_mismatch'
  | 'image_size_mismatch'
  | 'slide_size_unknown'
  | 'work_folder_failed';

export type SlideImagesResult =
  | { status: 'rendered'; images: AssetRef[]; widthPx: number; heightPx: number }
  | { status: 'skipped' }
  | { status: 'unavailable'; reason: SlideImagesUnavailableReason; detail: string };

// The programs to run (a name looked up on PATH, or a path) and how long each may take.
export interface SlideImageTools {
  soffice: string;
  pdftoppm: string;
  sofficeTimeoutMs: number;
  pdftoppmTimeoutMs: number;
}

export interface SlideImagesInput {
  pptxBytes: Uint8Array;
  // The number of slides in the Deck: the PDF must have exactly this many pages.
  slideCount: number;
  // The slide size in EMU (p:sldSz), or null when the deck does not say.
  slideWidthEmu: number | null;
  slideHeightEmu: number | null;
  // Stored PNGs go to `<outputDir>/assets/`.
  outputDir: string;
}

const DEFAULT_TOOLS: SlideImageTools = {
  soffice: 'soffice',
  pdftoppm: 'pdftoppm',
  sofficeTimeoutMs: SOFFICE_TIMEOUT_MS,
  pdftoppmTimeoutMs: PDFTOPPM_TIMEOUT_MS,
};

// LibreOffice 24.2 leaves hidden slides out of a PDF unless told otherwise, and
// then page N would no longer be slide N. The reference counts hidden slides
// as ordinary units, so they are exported too.
const PDF_EXPORT_FILTER = 'pdf:impress_pdf_Export:{"ExportHiddenSlides":{"type":"boolean","value":"true"}}';

// LibreOffice's user settings for this run, written as
// `user/registrymodifications.xcu` in the run's own profile folder before
// soffice starts. Each item sets one option under Security/Scripting:
// - BlockUntrustedRefererLinks makes LibreOffice refuse to load content (such
//   as a linked picture) from outside the document, so a deck cannot pull a
//   local file into its slide pictures through such a link.
// - MacroSecurityLevel 3 is the highest level ("very high": only macros from
//   trusted folders run, and this profile trusts none).
// - DisableMacrosExecution turns macro execution off altogether, whatever the
//   level says. Both are set so that neither LibreOffice's default nor a
//   change to it decides whether a deck's macros run.
// This narrows what a deck can make LibreOffice do; it does not remove it
// (other kinds of link, or other features, may still read outside the deck).
const SCRIPTING_SETTINGS_PATH = '/org.openoffice.Office.Common/Security/Scripting';
const LIBREOFFICE_SETTINGS = [
  { name: 'BlockUntrustedRefererLinks', value: 'true' },
  { name: 'MacroSecurityLevel', value: '3' },
  { name: 'DisableMacrosExecution', value: 'true' },
];
const LIBREOFFICE_SETTINGS_XCU = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema"'
    + ' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
  ...LIBREOFFICE_SETTINGS.map(
    (setting) => `<item oor:path="${SCRIPTING_SETTINGS_PATH}"><prop oor:name="${setting.name}" oor:op="fuse">`
      + `<value>${setting.value}</value></prop></item>`,
  ),
  '</oor:items>',
  '',
].join('\n');

// The environment a started program gets, in place of this process's own.
// The deck is untrusted and LibreOffice can be made to read local files, so
// it must not see anything this process holds, such as a model provider's
// key once a later step sets one. Only three variables are passed:
// - PATH, taken from this process (see program-search-path.ts): soffice is a
//   launcher script that finds the real program and its helpers on PATH, and a program named without a
//   folder ('soffice', 'pdftoppm') is looked up on it. On Linux this is the
//   only variable LibreOffice 24.2 and pdftoppm need to run.
// - HOME, set to the run's work folder (not taken from this process): not
//   needed to run, but anything a program writes or reads under "home" (for
//   example a font cache) then stays in the folder removed after the run.
//   Links in it lead to the user's own fonts (linkUserFonts).
// - TMPDIR, also the work folder: LibreOffice writes temporary files while it
//   exports. Without TMPDIR they go to /tmp, and where that is read-only (a
//   container, for example) the export fails.
// Nothing else (no locale): the paths given to the programs are
// all created here, and the programs fall back to their defaults.
function programEnvironment(workDir: string): NodeJS.ProcessEnv {
  return {
    PATH: programSearchPath(),
    HOME: workDir,
    TMPDIR: workDir,
  };
}

// The user's home folder, or null when there is none. In some containers HOME is unset and the
// user id has no entry in /etc/passwd; homedir() then throws. Such a user has no fonts of their own.
function homeFolder(): string | null {
  try {
    return homedir();
  } catch {
    return null;
  }
}

// Where fontconfig looks for the fonts one user installed, and for that user's font settings,
// under the home folder. The programs get a home folder of their own, so each of these is linked
// into it; without the links LibreOffice draws a slide with a substitute font and says nothing.
// A folder the user does not have gives a link to nothing, which fontconfig ignores.
async function linkUserFonts(workDir: string): Promise<void> {
  const home = homeFolder();
  if (home === null) {
    return;
  }
  const dataFolder = process.env.XDG_DATA_HOME || join(home, '.local', 'share');
  const configFolder = process.env.XDG_CONFIG_HOME || join(home, '.config');
  await mkdir(join(workDir, '.local', 'share'), { recursive: true });
  await mkdir(join(workDir, '.config'));
  await symlink(resolve(home, '.fonts'), join(workDir, '.fonts'));
  await symlink(resolve(dataFolder, 'fonts'), join(workDir, '.local', 'share', 'fonts'));
  await symlink(resolve(configFolder, 'fontconfig'), join(workDir, '.config', 'fontconfig'));
}

// How much of a failing program's stderr goes into the detail string.
const STDERR_TAIL_CHARS = 500;

// Names inside the temporary folder. The deck is always written as `deck.pptx`,
// so LibreOffice always writes `deck.pdf`, and pdftoppm writes
// `slide-<page>.png` with the page number zero-padded to the digit count of the
// last page (`slide-01.png` ... `slide-12.png`).
const DECK_FILE_NAME = 'deck.pptx';
const PDF_FILE_NAME = 'deck.pdf';
const PNG_PREFIX = 'slide';
const PNG_FILE_PATTERN = /^slide-(\d+)\.png$/;

// --- sizes -------------------------------------------------------------------

// The picture size for a slide size in EMU: always 1920 pixels wide, the height
// in proportion, rounded to the nearest pixel.
export function expectedSlideImageSize(slideWidthEmu: number, slideHeightEmu: number): { width: number; height: number } {
  const height = Math.round((SLIDE_IMAGE_WIDTH_PX * slideHeightEmu) / slideWidthEmu);
  return { width: SLIDE_IMAGE_WIDTH_PX, height };
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const IHDR_TYPE_OFFSET = 12;
const IHDR_WIDTH_OFFSET = 16;
const IHDR_HEIGHT_OFFSET = 20;
const IHDR_END = 24;

// A PNG's size from its first chunk, IHDR, which always comes straight after the
// 8-byte signature: width at bytes 16-19 and height at bytes 20-23, big-endian.
// Anything that is not a PNG with an IHDR there gives null.
export function readPngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < IHDR_END) {
    return null;
  }
  const hasSignature = PNG_SIGNATURE.every((byte, index) => bytes[index] === byte);
  const chunkType = new TextDecoder('latin1').decode(bytes.subarray(IHDR_TYPE_OFFSET, IHDR_WIDTH_OFFSET));
  if (!hasSignature || chunkType !== 'IHDR') {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(IHDR_WIDTH_OFFSET), height: view.getUint32(IHDR_HEIGHT_OFFSET) };
}

// --- the stage -----------------------------------------------------------------

export async function renderSlideImages(
  input: SlideImagesInput,
  tools: Partial<SlideImageTools> = {},
): Promise<SlideImagesResult> {
  if (input.slideWidthEmu === null || input.slideHeightEmu === null) {
    return unavailable('slide_size_unknown', 'the deck has no slide size (p:sldSz)');
  }
  const expectedSize = expectedSlideImageSize(input.slideWidthEmu, input.slideHeightEmu);
  const resolvedTools: SlideImageTools = { ...DEFAULT_TOOLS, ...tools };

  // Everything the programs read and write lives in a temporary folder, which
  // is removed whatever happens. Only checked PNGs are copied out, at the end.
  // A file-system error while using that folder is a typed result, not a throw:
  // it says nothing about the output folder, so it must not look like a failure
  // to write the output.
  let workDir: string | null = null;
  let checkedPages: CheckedPages | SlideImagesResult;
  try {
    // A full path, also when TMPDIR is a relative one: LibreOffice gets this folder as its own
    // TMPDIR, and with a relative path there it makes no PDF.
    workDir = await mkdtemp(resolve(tmpdir(), 'briefrender-slides-'));
    checkedPages = await renderInWorkDir(input, expectedSize, resolvedTools, workDir);
  } catch (error) {
    if (!isFileSystemError(error)) {
      throw error;
    }
    const failedPath = error.path ?? workDir ?? tmpdir();
    return unavailable('work_folder_failed', `cannot use the temporary folder ${failedPath} (${error.code})`);
  } finally {
    if (workDir !== null) {
      // Cleaning up must never hide the result, or throw when the folder is already gone.
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
  if ('status' in checkedPages) {
    return checkedPages;
  }

  // 4. Store them, in slide order. This is the output folder, not the work
  // folder: a file-system error here is thrown, and the command reports it as
  // "Cannot write output".
  const images: AssetRef[] = [];
  for (const pageBytes of checkedPages.pages) {
    images.push(await storeAsset(input.outputDir, pageBytes, 'image/png'));
  }
  return { status: 'rendered', images, widthPx: expectedSize.width, heightPx: expectedSize.height };
}

// The pages that passed every check, in slide order, still only in memory.
interface CheckedPages {
  pages: Uint8Array[];
}

// A Node file-system error: it has a `code` such as ENOENT and the `syscall` that failed.
function isFileSystemError(error: unknown): error is NodeJS.ErrnoException {
  const hasCode = error instanceof Error && 'code' in error && typeof error.code === 'string';
  const hasSyscall = error instanceof Error && 'syscall' in error && typeof error.syscall === 'string';
  return hasCode && hasSyscall;
}

async function renderInWorkDir(
  input: SlideImagesInput,
  expectedSize: { width: number; height: number },
  tools: SlideImageTools,
  workDir: string,
): Promise<CheckedPages | SlideImagesResult> {
  const deckPath = join(workDir, DECK_FILE_NAME);
  const profileDir = join(workDir, 'profile');
  const pdfDir = join(workDir, 'pdf');
  const pngDir = join(workDir, 'png');
  await writeFile(deckPath, input.pptxBytes);
  await mkdir(pdfDir);
  await mkdir(pngDir);
  await writeLibreOfficeSettings(profileDir);
  await linkUserFonts(workDir);

  // 1. Deck to PDF. A profile of its own (dp:149-155) keeps this run from
  // fighting over a lock with any other LibreOffice on the machine.
  const sofficeArgs = [
    '--headless',
    '--norestore',
    `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
    '--convert-to',
    PDF_EXPORT_FILTER,
    '--outdir',
    pdfDir,
    deckPath,
  ];
  const environment = programEnvironment(workDir);
  const sofficeRun = await runProgram(tools.soffice, sofficeArgs, tools.sofficeTimeoutMs, environment);
  if (sofficeRun.outcome !== 'finished') {
    return programUnavailable('soffice', sofficeRun);
  }
  const pdfPath = join(pdfDir, PDF_FILE_NAME);
  if (!(await fileExists(pdfPath))) {
    return unavailable('soffice_failed', 'soffice produced no PDF');
  }

  // 2. PDF to one PNG per page. Both scales are given: LibreOffice rounds the
  // page size up (9144000x5143500 EMU becomes 720x405.014 pt), so scaling the
  // width alone would give 1081 pixels where 1080 are expected.
  const pdftoppmArgs = [
    '-png',
    '-scale-to-x',
    String(expectedSize.width),
    '-scale-to-y',
    String(expectedSize.height),
    pdfPath,
    join(pngDir, PNG_PREFIX),
  ];
  const pdftoppmRun = await runProgram(tools.pdftoppm, pdftoppmArgs, tools.pdftoppmTimeoutMs, environment);
  if (pdftoppmRun.outcome !== 'finished') {
    return programUnavailable('pdftoppm', pdftoppmRun);
  }

  // 3. Check every page before storing any, so a failure stores nothing.
  // Because both scales were passed to pdftoppm, this confirms each picture's
  // pixel size; it cannot notice a PDF page whose proportions were wrong.
  const pngPaths = await pagePngPaths(pngDir);
  if (pngPaths.length !== input.slideCount) {
    return unavailable('page_count_mismatch', `${pngPaths.length} pages for ${input.slideCount} slides`);
  }
  const pages: Uint8Array[] = [];
  for (const [index, pngPath] of pngPaths.entries()) {
    const pageBytes = new Uint8Array(await readFile(pngPath));
    const size = readPngSize(pageBytes);
    const sizeMatches = size !== null && size.width === expectedSize.width && size.height === expectedSize.height;
    if (!sizeMatches) {
      const actual = size === null ? 'not a PNG' : `${size.width}x${size.height}`;
      const slideNumber = index + 1;
      return unavailable(
        'image_size_mismatch',
        `slide ${slideNumber} is ${actual}, expected ${expectedSize.width}x${expectedSize.height}`,
      );
    }
    pages.push(pageBytes);
  }

  return { pages };
}

// Creates the profile folder's `user` folder with the settings file in it, so
// LibreOffice starts with links to outside content blocked and macros off.
async function writeLibreOfficeSettings(profileDir: string): Promise<void> {
  const userDir = join(profileDir, 'user');
  await mkdir(userDir, { recursive: true });
  await writeFile(join(userDir, 'registrymodifications.xcu'), LIBREOFFICE_SETTINGS_XCU);
}

// pdftoppm's PNGs, sorted by page number as a number (not as text).
async function pagePngPaths(pngDir: string): Promise<string[]> {
  const pages: { pageNumber: number; path: string }[] = [];
  for (const fileName of await readdir(pngDir)) {
    const match = PNG_FILE_PATTERN.exec(fileName);
    if (match !== null) {
      pages.push({ pageNumber: Number(match[1]), path: join(pngDir, fileName) });
    }
  }
  pages.sort((a, b) => a.pageNumber - b.pageNumber);
  return pages.map((page) => page.path);
}

// --- running a program -----------------------------------------------------------

type ProgramRun =
  | { outcome: 'finished' }
  | { outcome: 'missing' }
  | { outcome: 'timed_out'; timeoutMs: number }
  | { outcome: 'exited'; exitCode: number; stderr: string }
  | { outcome: 'signalled'; signal: string; stderr: string }
  | { outcome: 'not_started'; reason: string };

// Runs a program with no shell. When the timeout passes, `execFile` asks the
// program to stop (SIGTERM) and waits for it to exit; its callback runs only
// once the program has ended. A program that ignored the signal would keep
// this call waiting, so the timeout is not a hard upper bound. The program
// gets only `environment`, never this process's own (see programEnvironment).
function runProgram(program: string, args: string[], timeoutMs: number, environment: NodeJS.ProcessEnv): Promise<ProgramRun> {
  const options = { timeout: timeoutMs, encoding: 'utf8' as const, env: environment };
  return new Promise((resolve) => {
    execFile(program, args, options, (error, _stdout, stderr) => {
      resolve(programRunFrom(error, stderr, timeoutMs));
    });
  });
}

function programRunFrom(error: ExecFileException | null, stderr: string, timeoutMs: number): ProgramRun {
  if (error === null) {
    return { outcome: 'finished' };
  }
  // ENOENT: there is no such program (not on PATH, or no file at that path).
  if (error.code === 'ENOENT') {
    return { outcome: 'missing' };
  }
  // `killed` is set when execFile itself stopped the program, which here only
  // the timeout does.
  if (error.killed === true) {
    return { outcome: 'timed_out', timeoutMs };
  }
  if (typeof error.code === 'number') {
    return { outcome: 'exited', exitCode: error.code, stderr };
  }
  if (typeof error.signal === 'string') {
    return { outcome: 'signalled', signal: error.signal, stderr };
  }
  // For example EACCES (not executable) or too much output.
  return { outcome: 'not_started', reason: String(error.code ?? error.message) };
}

function programUnavailable(program: 'soffice' | 'pdftoppm', run: Exclude<ProgramRun, { outcome: 'finished' }>): SlideImagesResult {
  const failedReason = program === 'soffice' ? 'soffice_failed' : 'pdftoppm_failed';
  switch (run.outcome) {
    case 'missing':
      return program === 'soffice'
        ? unavailable('soffice_missing', 'LibreOffice (soffice) was not found; install LibreOffice or put soffice on PATH')
        : unavailable('pdftoppm_missing', 'pdftoppm was not found; install poppler-utils');
    case 'timed_out':
      return unavailable(failedReason, `${program} timed out after ${run.timeoutMs / 1000} s`);
    case 'exited':
      return unavailable(failedReason, `${program} exited with code ${run.exitCode}: ${stderrTail(run.stderr)}`);
    case 'signalled':
      return unavailable(failedReason, `${program} was stopped by ${run.signal}: ${stderrTail(run.stderr)}`);
    case 'not_started':
      return unavailable(failedReason, `${program} could not be run: ${run.reason}`);
  }
}

function stderrTail(stderr: string): string {
  return stderr.slice(-STDERR_TAIL_CHARS).trim();
}

function unavailable(reason: SlideImagesUnavailableReason, detail: string): SlideImagesResult {
  return { status: 'unavailable', reason, detail };
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}
