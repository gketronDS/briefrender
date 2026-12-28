// The `take` command: gives a link or a file to takeIn (take-in.ts) and says what came of it.
import { readFile, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import type { CliIo } from './cli.ts';
import { findIsolationProblem } from '../../media-executor/src/isolation/isolation-problem.ts';
import { findUnwritableOutput } from './output-folder.ts';
import { interruptedExitCode } from './plan-command.ts';
import type { InterruptSignal, PlanEnvironment } from './plan-command.ts';
import { fileSystemError } from './plan-files.ts';
import { takeIn } from './take-in.ts';
import type { IntakeInput, IntakeResult, TakenIn, TakeInOptions } from './take-in.ts';

export const TAKE_USAGE_LINE = 'Usage: npm run cli -- take <link or file> --out <new folder> [--whole-folder] [--isolated]';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;
const MAX_LEFT_OUT_SHOWN = 20;

const PART_NAMES: Readonly<Record<TakenIn['kind'], string>> = {
  deck: 'slides', pdf: 'pages', notebook: 'parts', document: 'passages', web_page: 'passages', repository: 'passages',
};

// `isolation` says which container is used with --isolated.
export type TakeEnvironment = Pick<TakeInOptions, 'fetch' | 'safeFetch' | 'readRepository' | 'now' | 'isolation'> & Pick<PlanEnvironment, 'onInterrupt'>;

// argv is what follows 'take'.
export async function runTakeCommand(argv: string[], io: CliIo, environment: TakeEnvironment): Promise<number> {
  const args = parseTakeArguments(argv);
  if (args === null) {
    io.stderr.write(`${TAKE_USAGE_LINE}\n`);
    return EXIT_USAGE;
  }
  // The files of two sources in one folder would be taken for one video.
  if (!(await isEmptyOrMissing(args.folder))) {
    io.stderr.write(`${printableSentence(args.folder)} already holds files; name a new folder\n`);
    return EXIT_FAILED;
  }
  const unwritable = await findUnwritableOutput(args.folder, 'source.json');
  if (unwritable !== null) {
    io.stderr.write(`Cannot write output: ${unwritable.path} (${unwritable.code})\n`);
    return EXIT_FAILED;
  }

  const isolation = args.isolated ? (environment.isolation ?? {}) : undefined;
  const isolationProblem = isolation === undefined ? null : await findIsolationProblem(isolation);
  if (isolationProblem !== null) {
    io.stderr.write(`${printableSentence(isolationProblem)}\n`);
    return EXIT_FAILED;
  }

  const stopping = new AbortController();
  let interruptedBy: InterruptSignal | undefined;
  let stopListening: (() => void) | undefined;
  let result: IntakeResult;
  try {
    const input = await inputOf(args.given);
    // Ctrl-C must also stop the container. Without one it ends this program at once, as ever; so it
    // does while the file is read above, which may wait for a slow disk and cannot be stopped.
    if (isolation !== undefined) {
      stopListening = environment.onInterrupt?.((signal) => {
        interruptedBy ??= signal;
        stopping.abort();
      });
    }
    const { fetch, safeFetch, readRepository, now } = environment;
    const onProgress = (sentence: string) => io.stdout.write(`${sentence}\n`);
    result = await takeIn(input, { fetch, safeFetch, readRepository, now, wholeFolder: args.wholeFolder, isolation, signal: stopping.signal, outputDir: args.folder, onProgress });
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    io.stderr.write(`Cannot use ${printableSentence(fileError.path ?? args.given)} (${fileError.code})\n`);
    return EXIT_FAILED;
  } finally {
    stopListening?.();
  }
  // One that came after the files were written changes nothing.
  if (interruptedBy !== undefined && result.status !== 'ready') {
    // Looked up, because writing may have begun and then failed.
    const left = (await isEmptyOrMissing(args.folder)) ? 'Nothing was written.' : `${printableSentence(args.folder)} is not empty: what this command left there is not complete.`;
    io.stderr.write(`Interrupted by ${interruptedBy}. ${left}\n`);
    return interruptedExitCode(interruptedBy);
  }
  return report(result, args.folder, io);
}

function parseTakeArguments(argv: string[]): { given: string; folder: string; wholeFolder: boolean; isolated: boolean } | null {
  try {
    const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { out: { type: 'string' }, 'whole-folder': { type: 'boolean', default: false }, isolated: { type: 'boolean', default: false } } });
    const [given] = positionals;
    const isComplete = positionals.length === 1 && given !== undefined && values.out !== undefined && values.out.trim() !== '';
    return isComplete ? { given, folder: values.out as string, wholeFolder: values['whole-folder'], isolated: values.isolated } : null;
  } catch {
    // parseArgs throws on an unknown option or a missing option value.
    return null;
  }
}

// A name of a file on this computer is a file; anything else is taken for a link.
async function inputOf(given: string): Promise<IntakeInput> {
  if (/^https?:/i.test(given)) {
    return { link: given };
  }
  try {
    return { filename: basename(given), bytes: new Uint8Array(await readFile(given)) };
  } catch (error) {
    const isMissing = fileSystemError(error)?.code === 'ENOENT';
    // 'github.com/a/b' looks like a path; 'report.pdf' has no slash and is a file that is missing.
    if (isMissing && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\//i.test(given)) {
      return { link: given };
    }
    throw error;
  }
}

async function isEmptyOrMissing(folder: string): Promise<boolean> {
  try {
    return (await readdir(folder)).length === 0;
  } catch {
    // Missing, or no folder at all: findUnwritableOutput tells the two apart.
    return true;
  }
}

function report(result: IntakeResult, folder: string, io: CliIo): number {
  if (result.status === 'refused') {
    io.stderr.write(`${printableSentence(result.message)}\n`);
    return EXIT_FAILED;
  }
  if (result.status === 'choose') {
    const more = result.mayBeMore ? ', and there may be more' : '';
    const count = result.notebooks.length === 1 ? 'one notebook' : `${result.notebooks.length} notebooks`;
    io.stdout.write(`That folder holds ${count}${more}. Run again with the link of one, or with --whole-folder to read the folder as a project:\n`);
    for (const notebook of result.notebooks) {
      io.stdout.write(`  ${printableSentence(notebook.link)}\n`);
    }
    return EXIT_OK;
  }
  io.stdout.write(`${printableSentence(result.title)}: ${result.partCount} ${PART_NAMES[result.kind]}\n`);
  if (result.leftOut.length > 0) {
    io.stdout.write('Not read:\n');
    for (const reason of result.leftOut.slice(0, MAX_LEFT_OUT_SHOWN)) {
      io.stdout.write(`  ${printableSentence(reason)}\n`);
    }
    const hiddenCount = result.leftOut.length - MAX_LEFT_OUT_SHOWN;
    if (hiddenCount > 0) {
      io.stdout.write(`  and ${hiddenCount} more, listed in the file\n`);
    }
  }
  io.stdout.write(`Wrote ${join(folder, result.file)}\n`);
  return EXIT_OK;
}
