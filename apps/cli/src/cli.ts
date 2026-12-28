// The command line: runCli picks the command by its name. `decompose` (step 1) is in this
// file: it reads a .pptx deck and writes deck.json, its pictures and (unless skipped) one
// picture per slide into a folder. Every other command has a file of its own,
// <name>-command.ts: `brief` makes such a folder from a brief, with no .pptx, `plan`
// (step 2) turns the folder's deck.json into plan.json, `render` (step 3a) turns both into
// the manifest and the video, and `project` saves the folder in a database.
import { mkdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { decomposePptx } from '../../media-executor/src/decompose-pptx.ts';
import type { DecomposeResult } from '../../media-executor/src/decompose-pptx.ts';
import { skippedShapes } from '../../../packages/contracts/src/deck.ts';
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { DeckReadError, OutputLinkError } from '../../media-executor/src/errors.ts';
import { findOutsideLink, outsideLinkRefusal, writeFileAtomically } from '../../media-executor/src/job-files.ts';
import { readUntrustedFile } from '../../media-executor/src/isolation/read-untrusted-file.ts';
import type { UntrustedReadResult } from '../../media-executor/src/isolation/read-untrusted-file.ts';
import { sniffDeckFormat } from '../../media-executor/src/sniff.ts';
import type { SlideImagesResult } from '../../media-executor/src/slide-images.ts';
import { APP_USAGE_LINE, runAppCommand } from './app-command.ts';
import { BRIEF_USAGE_LINE, runBriefCommand } from './brief-command.ts';
import { CHECK_USAGE_LINE, runCheckCommand } from './check-command.ts';
import { COLLECT_USAGE_LINE, runCollectCommand } from './collect-command.ts';
import { DRAFT_USAGE_LINE, runDraftCommand } from './draft-command.ts';
import { EDIT_USAGE_LINE, runEditCommand } from './edit-command.ts';
import { FACTS_USAGE_LINE, runFactsCommand } from './facts-command.ts';
import { INSPECT_USAGE_LINE, runInspectCommand } from './inspect-command.ts';
import { PLAN_USAGE_LINE } from './plan-arguments.ts';
import { interruptedExitCode, runPlanCommand } from './plan-command.ts';
import type { InterruptSignal, PlanEnvironment } from './plan-command.ts';
import { PROJECT_USAGE_LINES } from './project-arguments.ts';
import { RENDER_USAGE_LINE, runRenderCommand } from './render-command.ts';
import { SCRIPT_USAGE_LINE, runScriptCommand } from './script-command.ts';
import { STORY_USAGE_LINE, runStoryCommand } from './story-command.ts';
import { TRACKING_USAGE_LINE, runTrackingCommand } from './tracking-command.ts';
import { UPDATE_USAGE_LINE, runUpdateCommand } from './update-command.ts';
import { VOICE_USAGE_LINE, runVoiceCommand } from './voice-command.ts';

export interface CliIo {
  stdout: { write(text: string): unknown };
  stderr: { write(text: string): unknown };
}

const USAGE_PREFIX = 'Usage: ';
const DECOMPOSE_USAGE_LINE = 'Usage: npm run cli -- decompose <deck.pptx> --out <folder> [--skip-slide-images] [--isolated]';

// In the order a user meets the commands.
const USAGE_LINES = [
  DECOMPOSE_USAGE_LINE,
  STORY_USAGE_LINE,
  COLLECT_USAGE_LINE,
  DRAFT_USAGE_LINE,
  BRIEF_USAGE_LINE,
  FACTS_USAGE_LINE,
  PLAN_USAGE_LINE,
  EDIT_USAGE_LINE,
  UPDATE_USAGE_LINE,
  INSPECT_USAGE_LINE,
  CHECK_USAGE_LINE,
  VOICE_USAGE_LINE,
  SCRIPT_USAGE_LINE,
  APP_USAGE_LINE,
  RENDER_USAGE_LINE,
  TRACKING_USAGE_LINE,
  ...PROJECT_USAGE_LINES,
];

// Only the first line keeps its 'Usage: '; the others are lined up under it. (The plan
// command's line has no prefix of its own.)
function usageText(): string {
  const commands = USAGE_LINES.map((line) => (line.startsWith(USAGE_PREFIX) ? line.slice(USAGE_PREFIX.length) : line));
  const indent = ' '.repeat(USAGE_PREFIX.length);
  return `${USAGE_PREFIX}${commands.join(`\n${indent}`)}\n`;
}

// Used when the caller passes no environment: no key and a fetch that refuses, so a
// plan run started this way can preview or use the stand-in but never send anything,
// and `collect` cannot reach GitHub.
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
  // Open the deck only inside a container; see docs/untrusted-files.md.
  isolated: boolean;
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
        isolated: { type: 'boolean' },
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
      isolated: parsed.values.isolated === true,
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
  return `  ${printableSentence(reason).replace(BLANK_RUN, ' ')}\n`;
}

function describeSlideImages(slideImages: SlideImagesResult): string {
  if (slideImages.status === 'rendered') {
    return `Slide images: rendered ${slideImages.images.length} at ${slideImages.widthPx}x${slideImages.heightPx}`;
  }
  if (slideImages.status === 'skipped') {
    return 'Slide images: skipped';
  }
  // The detail can quote a program's stderr, which may repeat text from the deck.
  return `Slide images: unavailable (${slideImages.reason}): ${printableSentence(slideImages.detail)}`;
}

// Ctrl-C must also stop the container, so the interruption is passed on to it.
async function readIsolated(
  deckBytes: Uint8Array,
  filename: string,
  options: { outputDir: string; renderSlideImages: boolean },
  environment: PlanEnvironment,
): Promise<UntrustedReadResult & { interruptedBy?: InterruptSignal }> {
  const interruption = new AbortController();
  let interruptedBy: InterruptSignal | undefined;
  const stopListening = environment.onInterrupt?.((signal) => {
    interruptedBy ??= signal;
    interruption.abort();
  });
  try {
    const image = environment.env.BRIEFRENDER_READER_IMAGE;
    const read = await readUntrustedFile(deckBytes, filename, { ...options, image, signal: interruption.signal });
    if (interruptedBy === undefined) {
      return read;
    }
    // Also when the reading had just ended: nobody expects a deck.json after Ctrl-C.
    return { status: 'failed', code: 'interrupted', message: 'reading the file was interrupted', interruptedBy };
  } finally {
    stopListening?.();
  }
}

function isolatedExitCode(read: { code: string; interruptedBy?: InterruptSignal }): number {
  if (read.interruptedBy !== undefined) {
    return interruptedExitCode(read.interruptedBy);
  }
  return read.code === 'unknown_format' ? EXIT_USAGE : EXIT_FAILED;
}

export async function runCli(argv: string[], io: CliIo, planEnvironment?: PlanEnvironment): Promise<number> {
  const environment = planEnvironment ?? NO_NETWORK_ENVIRONMENT;
  const commandArguments = argv.slice(1);
  switch (argv[0]) {
    case 'brief':
      return runBriefCommand(commandArguments, io);
    case 'collect':
      return runCollectCommand(commandArguments, io, environment);
    case 'draft':
      return runDraftCommand(commandArguments, io);
    case 'facts':
      return runFactsCommand(commandArguments, io);
    case 'plan':
      // The plan command reads its own name too.
      return runPlanCommand(argv, io, environment);
    case 'edit':
      return runEditCommand(commandArguments, io);
    case 'update':
      return runUpdateCommand(commandArguments, io);
    case 'inspect':
      return runInspectCommand(commandArguments, io);
    case 'check':
      return runCheckCommand(commandArguments, io);
    case 'voice':
      // The voice command gets its own key and nothing else of the environment.
      return runVoiceCommand(commandArguments, io, {
        environment: { elevenLabsApiKey: environment.env.ELEVENLABS_API_KEY, fetch: environment.fetch, onInterrupt: environment.onInterrupt },
      });
    case 'script':
      return runScriptCommand(commandArguments, io, environment);
    case 'app':
      return runAppCommand(commandArguments, io, environment, runCli);
    case 'story':
      return runStoryCommand(commandArguments, io, environment);
    case 'render':
      return runRenderCommand(commandArguments, io, { onInterrupt: environment.onInterrupt });
    case 'tracking':
      return runTrackingCommand(commandArguments, io, environment.env);
    case 'project': {
      // Loaded only here: it brings the database driver, which no other command needs.
      const { runProjectCommand } = await import('./project-command.ts');
      return runProjectCommand(commandArguments, io, environment.env);
    }
  }

  const args = parseDecomposeArguments(argv);
  if (args === null) {
    io.stderr.write(usageText());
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
  // With --isolated not even the format is looked at here; the container does that.
  const format = args.isolated ? 'pptx' : await sniffDeckFormat(deckBytes, filename);
  if (format !== 'pptx') {
    io.stderr.write(`Only .pptx decks are supported in this step (detected: ${format ?? 'unknown'})\n`);
    return EXIT_USAGE;
  }

  const outsideLink = await findOutsideLink(args.outputDir, ['deck.json', 'assets']);
  if (outsideLink !== null) {
    io.stderr.write(`${outsideLinkRefusal(outsideLink, 'written')}\n`);
    return EXIT_FAILED;
  }

  // The output folder is not created here: decomposePptx writes pictures only
  // after the whole deck has been read and checked, so a refused deck leaves nothing.
  let result: DecomposeResult;
  const readOptions = { outputDir: args.outputDir, renderSlideImages: !args.skipSlideImages };
  try {
    if (args.isolated) {
      const read = await readIsolated(deckBytes, filename, readOptions, environment);
      if (read.status !== 'read') {
        io.stderr.write(`Cannot read deck: ${printableSentence(read.message)}\n`);
        return isolatedExitCode(read);
      }
      result = read;
    } else {
      result = await decomposePptx(deckBytes, filename, readOptions);
    }
    await mkdir(args.outputDir, { recursive: true });
    const deckJsonPath = join(args.outputDir, 'deck.json');
    await writeFileAtomically(deckJsonPath, JSON.stringify(result.deck, null, 2) + '\n');
  } catch (error) {
    if (error instanceof DeckReadError) {
      // The message can quote the deck (a zip entry name, an attribute value).
      io.stderr.write(`Cannot read deck: ${printableSentence(error.message)}\n`);
      return EXIT_FAILED;
    }
    if (error instanceof OutputLinkError) {
      io.stderr.write(`Cannot write output: ${printableSentence(error.message)}\n`);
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
