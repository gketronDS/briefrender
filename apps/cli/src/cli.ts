// The command line: `decompose` (step 1) reads a .pptx deck and writes deck.json, its
// pictures and (unless skipped) one picture per slide into a folder; `brief` (in
// brief-command.ts) makes such a folder from a brief, with no .pptx; `plan` (step 2,
// in plan-command.ts) turns that folder's deck.json into plan.json; `render` (step 3a,
// in render-command.ts) turns deck.json and plan.json into the manifest and the video.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { decomposePptx } from '../../media-executor/src/decompose-pptx.ts';
import type { DecomposeResult } from '../../media-executor/src/decompose-pptx.ts';
import { skippedShapes } from '../../../packages/contracts/src/deck.ts';
import { DeckReadError, OutputLinkError } from '../../media-executor/src/errors.ts';
import { sniffDeckFormat } from '../../media-executor/src/sniff.ts';
import { printable } from './printable.ts';
import type { SlideImagesResult } from '../../media-executor/src/slide-images.ts';
import { BRIEF_USAGE_LINE, runBriefCommand } from './brief-command.ts';
import { PLAN_USAGE_LINE } from './plan-arguments.ts';
import { runPlanCommand } from './plan-command.ts';
import type { PlanEnvironment } from './plan-command.ts';
import { RENDER_USAGE_LINE, runRenderCommand } from './render-command.ts';
import { VOICE_USAGE_LINE, runVoiceCommand } from './voice-command.ts';

export interface CliIo {
  stdout: { write(text: string): unknown };
  stderr: { write(text: string): unknown };
}

// The first line is the decompose usage; the other usages are lined up under it.
const USAGE_LINE = 'Usage: npm run cli -- decompose <deck.pptx> --out <folder> [--skip-slide-images]';
const BRIEF_USAGE_WITHOUT_PREFIX = BRIEF_USAGE_LINE.slice('Usage: '.length);
const RENDER_USAGE_WITHOUT_PREFIX = RENDER_USAGE_LINE.slice('Usage: '.length);
const VOICE_USAGE_WITHOUT_PREFIX = VOICE_USAGE_LINE.slice('Usage: '.length);
const USAGE_TEXT = `${USAGE_LINE}\n       ${BRIEF_USAGE_WITHOUT_PREFIX}\n       ${PLAN_USAGE_LINE}\n       ${VOICE_USAGE_WITHOUT_PREFIX}\n       ${RENDER_USAGE_WITHOUT_PREFIX}\n`;

// Used when the caller passes no environment: no key and a fetch that refuses, so a
// plan run started this way can preview or use the stand-in but never send anything.
const NO_NETWORK_ENVIRONMENT: PlanEnvironment = {
  env: {},
  fetch: async () => {
    throw new Error('No network access was given to this command.');
  },
};

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

interface DecomposeArguments {
  deckPath: string;
  outputDir: string;
  skipSlideImages: boolean;
}

// Returns null for anything that is not `decompose <deck> --out <folder>`.
function parseDecomposeArguments(argv: string[]): DecomposeArguments | null {
  const [command, ...rest] = argv;
  if (command !== 'decompose') {
    return null;
  }
  try {
    const parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        out: { type: 'string' },
        'skip-slide-images': { type: 'boolean' },
      },
    });
    const outputDir = parsed.values.out;
    if (parsed.positionals.length !== 1 || outputDir === undefined) {
      return null;
    }
    // An empty or blank --out (often an unset shell variable) would otherwise
    // mean the current folder, so it is bad usage rather than a place to write.
    const outputDirIsBlank = outputDir.trim() === '';
    if (outputDirIsBlank) {
      return null;
    }
    return {
      deckPath: parsed.positionals[0] as string,
      outputDir,
      skipSlideImages: parsed.values['skip-slide-images'] === true,
    };
  } catch {
    // parseArgs throws on an unknown option or a missing option value.
    return null;
  }
}

// A Node file-system error: it has a `code` such as ENOENT and the `syscall` that failed.
function isFileSystemError(error: unknown): error is NodeJS.ErrnoException & { dest?: string } {
  const hasCode = error instanceof Error && 'code' in error && typeof error.code === 'string';
  const hasSyscall = error instanceof Error && 'syscall' in error && typeof error.syscall === 'string';
  return hasCode && hasSyscall;
}

// Characters that show as blank space: all of Unicode's spaces, and the braille and Hangul
// blanks, which are not counted as spaces.
const BLANK_RUN = /[\s\u2800\u115f\u1160\u3164\uffa0]+/g;

// A skip reason can quote the deck, for example a placeholder type. A deck could pad it with
// spaces up to the terminal's width, so that the rest wraps and looks like a line of the
// command's own; each run of spaces is therefore printed as one.
function skipReasonLine(reason: string): string {
  return `  ${printable(reason).replace(BLANK_RUN, ' ')}\n`;
}

function describeSlideImages(slideImages: SlideImagesResult): string {
  if (slideImages.status === 'rendered') {
    return `Slide images: rendered ${slideImages.images.length} at ${slideImages.widthPx}x${slideImages.heightPx}`;
  }
  if (slideImages.status === 'skipped') {
    return 'Slide images: skipped';
  }
  // The detail can quote a program's stderr, which may repeat text from the deck.
  return `Slide images: unavailable (${slideImages.reason}): ${printable(slideImages.detail)}`;
}

export async function runCli(argv: string[], io: CliIo, planEnvironment?: PlanEnvironment): Promise<number> {
  if (argv[0] === 'plan') {
    return runPlanCommand(argv, io, planEnvironment ?? NO_NETWORK_ENVIRONMENT);
  }
  if (argv[0] === 'brief') {
    return runBriefCommand(argv.slice(1), io);
  }
  if (argv[0] === 'render') {
    return runRenderCommand(argv.slice(1), io, { onInterrupt: planEnvironment?.onInterrupt });
  }

  if (argv[0] === 'voice') {
    // The voice command gets its own key and nothing else of the environment.
    const { env, fetch, onInterrupt } = planEnvironment ?? NO_NETWORK_ENVIRONMENT;
    return runVoiceCommand(argv.slice(1), io, { environment: { elevenLabsApiKey: env.ELEVENLABS_API_KEY, fetch, onInterrupt } });
  }

  const args = parseDecomposeArguments(argv);
  if (args === null) {
    io.stderr.write(USAGE_TEXT);
    return EXIT_USAGE;
  }

  let deckBytes: Uint8Array;
  try {
    deckBytes = new Uint8Array(await readFile(args.deckPath));
  } catch (error) {
    // Any Node error with a code counts, also ones with no syscall such as
    // ERR_FS_FILE_TOO_LARGE for a file too big to read into memory.
    if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
      io.stderr.write(`Cannot read deck: cannot open ${args.deckPath} (${error.code})\n`);
      return EXIT_FAILED;
    }
    throw error;
  }

  const filename = basename(args.deckPath);
  const format = await sniffDeckFormat(deckBytes, filename);
  if (format !== 'pptx') {
    io.stderr.write(`Only .pptx decks are supported in this step (detected: ${format ?? 'unknown'})\n`);
    return EXIT_USAGE;
  }

  // The output folder is not created here: decomposePptx writes pictures only
  // after the whole deck has been read and checked, so a refused deck leaves nothing.
  let result: DecomposeResult;
  try {
    result = await decomposePptx(deckBytes, filename, {
      outputDir: args.outputDir,
      renderSlideImages: !args.skipSlideImages,
    });
    await mkdir(args.outputDir, { recursive: true });
    const deckJsonPath = join(args.outputDir, 'deck.json');
    await writeFile(deckJsonPath, JSON.stringify(result.deck, null, 2) + '\n');
  } catch (error) {
    if (error instanceof DeckReadError) {
      // The message can quote the deck (a zip entry name, an attribute value).
      io.stderr.write(`Cannot read deck: ${printable(error.message)}\n`);
      return EXIT_FAILED;
    }
    if (error instanceof OutputLinkError) {
      io.stderr.write(`Cannot write output: ${printable(error.message)}\n`);
      return EXIT_FAILED;
    }
    if (isFileSystemError(error)) {
      // For a rename, `dest` is the file the user knows; `path` is a temporary name.
      const failedPath = error.dest ?? error.path ?? args.outputDir;
      io.stderr.write(`Cannot write output: ${failedPath} (${error.code})\n`);
      return EXIT_FAILED;
    }
    throw error;
  }

  const elementCount = Object.keys(result.deck.elements).length;
  io.stdout.write(`Deck ${result.deck.id}: ${result.deck.units.length} slides, ${elementCount} elements\n`);
  io.stdout.write(`Wrote ${join(args.outputDir, 'deck.json')}\n`);
  io.stdout.write(`${describeSlideImages(result.slideImages)}\n`);
  const leftOut = skippedShapes(result.deck);
  if (leftOut.length > 0) {
    const shapeWord = leftOut.length === 1 ? 'shape' : 'shapes';
    io.stdout.write(`Skipped ${leftOut.length} ${shapeWord}:\n`);
    for (const shape of leftOut) {
      io.stdout.write(skipReasonLine(shape.reason));
    }
  }
  return EXIT_OK;
}
