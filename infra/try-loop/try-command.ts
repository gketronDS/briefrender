// The `try` command around the loop: checks what it needs, hears Ctrl-C, and says why it stops.
import { createServer } from 'node:net';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';
import { printableLine, printableSentence } from '../../packages/contracts/src/printable-text.ts';
import { parseTryArguments, TRY_USAGE_LINE } from './arguments.ts';
import { isBranchName, readRealAddress } from './followed-branches.ts';
import { gitProblem, runGit } from './git.ts';
import type { InstallCommand } from './install.ts';
import { takeLoopLock } from './loop-lock.ts';
import type { ServiceState } from './loop-lock.ts';
import { findMissingFile } from './page-command.ts';
import type { Videos } from './page-command.ts';
import { killRunningGroups } from './run-program.ts';
import { shellWord } from './shell-word.ts';
import { openTriedCopy } from './tried-copy.ts';
import { runTryLoop } from './try-loop.ts';
import type { InstalledVersion } from './try-loop.ts';

const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

const STOP_REASONS = {
  SIGINT: { reason: 'you pressed Ctrl-C.', exitCode: 0 },
  SIGTERM: { reason: 'another command asked it to end, such as npm run off.', exitCode: 143 },
  SIGHUP: { reason: 'the terminal was closed.', exitCode: 129 },
} as const;
type StopSignal = keyof typeof STOP_REASONS;

// One press of Ctrl-C arrives twice: from the terminal, and again from npm, which passes it on.
// A second one this soon after the first is the same press.
const SAME_PRESS_MS = 500;
const SAY_STOPPING_AFTER_MS = 2_000;

export interface TrySettings {
  // The user's own checkout, which holds this code.
  checkoutRoot: string;
  // The only place code is fetched from. No option or variable changes it.
  address: string;
  intervalMs: number;
  installCommand: InstallCommand;
}

// What to run, once the arguments are understood.
export interface LoopRequest {
  videos: Videos;
  // Not checked yet; see isBranchName.
  branches: string[];
  port: number;
}

// What differs between `npm run try`, in a terminal, and `npm run on`, in the background.
export interface Surroundings {
  isInBackground: boolean;
  howToStop: string;
  // See TryLoopOptions.
  restart: string;
  // Called once, when all checks have passed and the page is about to start. Nothing waits for
  // it. `stop` fires when the command ends.
  onStart: (say: (line: string) => void, stop: AbortSignal, onServices: (services: ServiceState[]) => void) => void;
  // Given to the page besides what environment.ts lets through.
  pageVariables: Record<string, string>;
  // See TryLoopOptions.
  prepareVersion: (version: InstalledVersion, say: (line: string) => void, stop: AbortSignal) => Promise<void>;
  // What to say before the line "Stopped:".
  lastLines: () => string[];
}

const IN_TERMINAL: Surroundings = {
  isInBackground: false,
  howToStop: 'Press Ctrl-C to stop.',
  restart: 'Ctrl-C and the same command',
  onStart: () => {},
  pageVariables: {},
  prepareVersion: async () => {},
  lastLines: () => [],
};

export interface CommandEnd {
  reason: string;
  exitCode: number;
}

export const failed = (reason: string): CommandEnd => ({ reason, exitCode: EXIT_FAILED });
export const NOT_UNDERSTOOD: CommandEnd = { reason: 'the command was not understood; the line with "Usage" shows how to write it.', exitCode: EXIT_USAGE };

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

// `npm run try`. Ends the process.
export async function runTryCommand(argv: string[], settings: TrySettings): Promise<void> {
  await runLoopCommand(() => readTryRequest(argv), settings, IN_TERMINAL);
}

async function readTryRequest(argv: string[]): Promise<LoopRequest | CommandEnd> {
  // npm sets INIT_CWD to the folder the user typed the command in.
  const args = parseTryArguments(argv, process.env.INIT_CWD ?? process.cwd());
  if (args === null || args.folder === null) {
    process.stderr.write(`${TRY_USAGE_LINE}\n`);
    return NOT_UNDERSTOOD;
  }
  // The page checks the files too, but the loop would take its refusal for a fault in the pushed
  // code and wait for a push that cannot help.
  const missingFile = await findMissingFile(args.folder);
  if (missingFile !== null) {
    return failed(`${printableLine(args.folder, { maxLength: 300 })} is not a job folder: it has no ${missingFile}.`);
  }
  return { videos: { videosFolder: dirname(args.folder), jobFolder: args.folder }, branches: args.branches, port: args.port };
}

// Runs the loop with all that is around it, and ends the process.
export async function runLoopCommand(readRequest: () => Promise<LoopRequest | CommandEnd>, settings: TrySettings, surroundings: Surroundings): Promise<void> {
  // After the terminal was closed nothing more can be written; the page must still be ended.
  process.stdout.on('error', () => {});
  process.stderr.on('error', () => {});
  // Whatever ends this process, also an error in this code, takes the page along.
  process.on('exit', killRunningGroups);
  const endProcess = (end: CommandEnd) => {
    surroundings.lastLines().forEach(say);
    // The callback also runs when the line cannot be written.
    process.stdout.write(`Stopped: ${end.reason}\n`, () => process.exit(end.exitCode));
  };
  process.on('uncaughtException', (error) => endProcess(unexpected(error)));

  const { stop, heard } = listenForStop(endProcess);
  const end = await runUntilStopped(readRequest, settings, surroundings, stop).catch(unexpected);
  const signal = heard();
  endProcess(end ?? STOP_REASONS[signal ?? 'SIGINT']);
}

function unexpected(error: unknown): CommandEnd {
  const message = error instanceof Error ? error.message : String(error);
  return failed(printableSentence(`something unexpected went wrong: ${message}`));
}

function listenForStop(endProcess: (end: CommandEnd) => void): { stop: AbortSignal; heard: () => StopSignal | null } {
  const stopping = new AbortController();
  let first: { signal: StopSignal; at: number } | null = null;

  const hear = (signal: StopSignal) => {
    const now = performance.now();
    if (first === null) {
      first = { signal, at: now };
      const sayStopping = () => say('Finishing work that has begun. Press Ctrl-C again to end at once.');
      setTimeout(sayStopping, SAY_STOPPING_AFTER_MS).unref();
      stopping.abort();
      return;
    }
    if (signal === 'SIGINT' && now - first.at > SAME_PRESS_MS) {
      endProcess({ reason: 'at once, because you pressed Ctrl-C again.', exitCode: 130 });
    }
  };
  for (const signal of Object.keys(STOP_REASONS) as StopSignal[]) {
    process.on(signal, () => hear(signal));
  }
  return { stop: stopping.signal, heard: () => first?.signal ?? null };
}

// Null when a signal stopped it.
async function runUntilStopped(readRequest: () => Promise<LoopRequest | CommandEnd>, settings: TrySettings, surroundings: Surroundings, stop: AbortSignal): Promise<CommandEnd | null> {
  const request = await readRequest();
  if ('reason' in request) {
    return request;
  }

  const noGit = await findGitProblem(settings.checkoutRoot);
  if (noGit !== null) {
    return failed(noGit);
  }
  for (const branch of request.branches) {
    if (!(await isBranchName(settings.checkoutRoot, branch))) {
      return { reason: `"${printableLine(branch, { maxLength: 300 })}" is not a branch name.`, exitCode: EXIT_USAGE };
    }
  }
  const realAddress = await readRealAddress(settings.checkoutRoot, settings.address);
  if (realAddress !== settings.address) {
    // The other address is not shown: a GitHub token is often kept in it.
    return failed(`your Git settings send the address ${settings.address} to another place (a setting such as url.<address>.insteadOf); code from another place is not run. docs/try-on-your-mac.md shows how to find the setting.`);
  }
  const opened = await openTriedCopy(settings.checkoutRoot);
  if (!opened.ok) {
    return failed(opened.problem);
  }
  const lock = takeLoopLock(opened.copy.stateFolder, {
    processId: process.pid,
    isInBackground: surroundings.isInBackground,
    page: 'starting',
    port: request.port,
    services: [],
  });
  if (lock === null) {
    return failed('this command is already running for this repository, perhaps in another terminal window or in the background; npm run off ends it.');
  }

  stop.addEventListener('abort', () => lock.update({ page: 'ending' }));
  try {
    if (!(await isPortFree(request.port))) {
      return failed(`port ${request.port} is in use, perhaps by a page that is still open; end that program or choose another port with --port.`);
    }
    say(describeBranches(request.branches));
    say(`Only code from ${settings.address} is run. Looking for a push every ${settings.intervalMs / 1000} seconds.`);
    say(`For other commands in this version: cd ${shellWord(opened.copy.path)}`);
    say(surroundings.howToStop);
    surroundings.onStart(say, stop, (services) => lock.update({ services }));
    const problem = await runTryLoop({
      ...request,
      ...settings,
      copy: opened.copy,
      restart: surroundings.restart,
      pageVariables: surroundings.pageVariables,
      prepareVersion: (version) => surroundings.prepareVersion(version, say, stop),
      now: () => new Date(),
      say,
      onOutput: (chunk) => process.stdout.write(chunk),
      onPage: (page) => lock.update({ page }),
      stop,
    });
    return problem === null ? null : failed(problem);
  } finally {
    lock.release();
  }
}

// Null when Git can be used.
export async function findGitProblem(folder: string): Promise<string | null> {
  const version = await runGit(folder, ['--version']);
  return version.exitCode === 0 ? null : `Git is not installed or does not work (${gitProblem(version)}).`;
}

function describeBranches(branches: string[]): string {
  const shown = branches.map((branch) => printableLine(branch, { maxLength: 300 }));
  if (shown.length === 1) {
    return `Following only the branch ${shown[0]}`;
  }
  return `Following the branches ${shown.join(' and ')}; the one with the newest commit is run.`;
}

function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}
