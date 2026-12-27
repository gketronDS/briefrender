// Runs poppler's three programs on one PDF: pdfinfo (pages), pdftotext (texts and their places)
// and pdftoppm (a picture per page). Slide pictures already need poppler.
//
// The only things on a command line are paths made here; nothing the document says gets there.
// This is not a sandbox: poppler opens the file as it is, so only use it on files you trust.
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DeckReadError } from '../errors.ts';
import { runNativeProgram } from '../native-program.ts';
import { readPngSize, SLIDE_IMAGE_WIDTH_PX } from '../slide-images.ts';

export interface PopplerTools {
  pdfinfo: string;
  pdftotext: string;
  pdftoppm: string;
  // For each program.
  timeoutMs: number;
}

const DEFAULT_TOOLS: PopplerTools = { pdfinfo: 'pdfinfo', pdftotext: 'pdftotext', pdftoppm: 'pdftoppm', timeoutMs: 300_000 };

export interface PdfContent {
  // Each page's turn in degrees; as many as there are pages.
  rotations: number[];
  layoutFile: string;
  // One PNG file per page, or null when they were not asked for. They are gone once `use` is done.
  picturePaths: string[] | null;
}

const MAX_PAGES = 200;
const MAX_LAYOUT_BYTES = 64 * 1024 * 1024;

// Reads the PDF and hands its content to `use`, then removes the temporary files. The pictures stay
// files, because those of 200 pages together can need gigabytes of memory.
export async function withPdfContent<Result>(
  bytes: Uint8Array,
  wantPictures: boolean,
  chosenTools: Partial<PopplerTools>,
  use: (content: PdfContent) => Promise<Result>,
): Promise<Result> {
  const tools = { ...DEFAULT_TOOLS, ...chosenTools };
  const workDir = await mkdtemp(resolve(tmpdir(), 'briefrender-pdf-work-'));
  try {
    const pdfPath = join(workDir, 'document.pdf');
    await writeFile(pdfPath, bytes);
    const rotations = await readRotations(pdfPath, tools);
    const layoutFile = await readLayoutFile(pdfPath, workDir, tools);
    const picturePaths = wantPictures ? await drawPages(pdfPath, workDir, rotations.length, tools) : null;
    return await use({ rotations, layoutFile, picturePaths });
  } finally {
    // Cleaning up must never hide the result.
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function readRotations(pdfPath: string, tools: PopplerTools): Promise<number[]> {
  const output = await run('pdfinfo', ['-enc', 'UTF-8', '-f', '1', '-l', String(MAX_PAGES), pdfPath], tools);
  // The document's title and other fields of its author come first and could hold a line that
  // looks like this one, so the last one counts.
  const pageCount = Number([...output.matchAll(/^Pages: +(\d+)$/gm)].at(-1)?.[1] ?? 0);
  if (/^Encrypted: +yes \(.*\bcopy:no\b/m.test(output)) {
    throw new DeckReadError('locked_pdf', 'the PDF does not allow its text to be copied');
  }
  if (pageCount > MAX_PAGES) {
    throw new DeckReadError('too_large', `the PDF has ${pageCount} pages, and at most ${MAX_PAGES} can be used`);
  }
  const rotations = [...output.matchAll(/^Page +\d+ rot: +(\d+)$/gm)].slice(-pageCount).map((match) => Number(match[1]));
  if (pageCount === 0 || rotations.length !== pageCount) {
    throw new DeckReadError('invalid_pdf', 'the PDF has no pages that can be read');
  }
  return rotations;
}

async function readLayoutFile(pdfPath: string, workDir: string, tools: PopplerTools): Promise<string> {
  const layoutPath = join(workDir, 'layout.html');
  // -cropbox: places are measured on the visible page, as in the pictures.
  await run('pdftotext', ['-cropbox', '-bbox-layout', '-enc', 'UTF-8', pdfPath, layoutPath], tools);
  if ((await stat(layoutPath)).size > MAX_LAYOUT_BYTES) {
    throw new DeckReadError('too_large', 'the PDF holds more text than can be used');
  }
  return readFile(layoutPath, 'utf8');
}

async function drawPages(pdfPath: string, workDir: string, pageCount: number, tools: PopplerTools): Promise<string[]> {
  const pictureDir = join(workDir, 'pages');
  await mkdir(pictureDir);
  // The longer side gets this many pixels, so that a tall page does not become a huge picture.
  await run('pdftoppm', ['-cropbox', '-png', '-scale-to', String(SLIDE_IMAGE_WIDTH_PX), pdfPath, join(pictureDir, 'page')], tools);

  // 'page-07.png': the numbers all have the same number of digits, so the names sort as numbers.
  const names = (await readdir(pictureDir)).sort();
  if (names.length !== pageCount) {
    throw new DeckReadError('program_failed', `pdftoppm drew ${names.length} pages of ${pageCount}`);
  }
  const paths = names.map((name) => join(pictureDir, name));
  for (const [index, path] of paths.entries()) {
    if (readPngSize(new Uint8Array(await readFile(path))) === null) {
      throw new DeckReadError('program_failed', `pdftoppm made no picture of page ${index + 1}`);
    }
  }
  return paths;
}

type Program = 'pdfinfo' | 'pdftotext' | 'pdftoppm';

// Gives what the program printed, or says in plain words why it did not work.
async function run(program: Program, args: string[], tools: PopplerTools): Promise<string> {
  const result = await runNativeProgram(tools[program], args, { timeoutMs: tools.timeoutMs });
  switch (result.outcome) {
    case 'finished':
      return result.stdout;
    case 'missing':
      throw new DeckReadError('program_missing', `${program} was not found; install poppler (on Linux: poppler-utils)`);
    case 'timed_out':
      throw new DeckReadError('program_failed', `${program} was stopped after ${result.timeoutMs / 1000} s`);
    case 'exited':
      if (/incorrect password/i.test(result.stderr)) {
        throw new DeckReadError('locked_pdf', 'the PDF needs a password; save a copy without one and use that');
      }
      throw new DeckReadError('invalid_pdf', `the PDF is damaged or is not a PDF (${program} could not read it)`, { cause: result.stderr });
    case 'interrupted':
    case 'signalled':
    case 'not_started':
      throw new DeckReadError('program_failed', `${program} stopped before it was done`);
  }
}
