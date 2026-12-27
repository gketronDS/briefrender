// The `try` command around the loop: checks what it needs, hears Ctrl-C, and says why it stops.
import { stat } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { printableLine, printableSentence } from '../../packages/contracts/src/printable-text.ts';
import { parseTryArguments, TRY_USAGE_LINE } from './arguments.ts';
import { isBranchName, readRealAddress } from './followed-branches.ts';
import { gitProblem, runGit } from './git.ts';
import type { InstallCommand } from './install.ts';
import { takeLoopLock } from './loop-lock.ts';
import { killRunningGroups } from './run-program.ts';
import { openTriedCopy } from './tried-copy.ts';
import { runTryLoop } from './try-loop.ts';

const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

const STOP_REASONS = {
  SIGINT: { reason: 'you pressed Ctrl-C.', exitCode: 0 },
  SIGTERM: { reason: 'another program asked it to end.', exitCode: 143 },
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
  // Set by `npm run local`, which runs this same command with a little around it.
  extras?: TryExtras;
}

export interface TryExtras {
  usageLine: string;
  // The job folder when none is typed, and lines that say how to make it.
  defaultFolder: string;
  howToMakeDefaultFolder: string[];
  // Called once, when all checks have passed and the page is about to start. Nothing waits for
  // it. `stop` fires when the command ends.
  onStart: (say: (line: string) => void, stop: AbortSignal) => void;
  // What to say before the line "Stopped:".
  lastLines: () => string[];
}

interface CommandEnd {
  reason: string;
  exitCode: number;
}

const failed = (reason: string): CommandEnd => ({ reason, exitCode: EXIT_FAILED });

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

// Runs the command and ends the process.
export async function runTryCommand(argv: string[], settings: TrySettings): Promise<void> {
  // After the terminal was closed nothing more can be written; the page must still be ended.
  process.stdout.on('error', () => {});
  process.stderr.on('error', () => {});
  // Whatever ends this process, also an error in this code, takes the page along.
  process.on('exit', killRunningGroups);
  const endProcess = (end: CommandEnd) => {
    settings.extras?.lastLines().forEach(say);
    // The callback also runs when the line cannot be written.
    process.stdout.write(`Stopped: ${end.reason}\n`, () => process.exit(end.exitCode));
  };
  process.on('uncaughtException', (error) => endProcess(unexpected(error)));

  const { stop, heard } = listenForStop(endProcess);
  const end = await runUntilStopped(argv, settings, stop).catch(unexpected);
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
async function runUntilStopped(argv: string[], settings: TrySettings, stop: AbortSignal): Promise<CommandEnd | null> {
  // npm sets INIT_CWD to the folder the user typed the command in.
  const args = parseTryArguments(argv, process.env.INIT_CWD ?? process.cwd(), settings.extras?.defaultFolder);
  if (args === null) {
    process.stderr.write(`${settings.extras?.usageLine ?? TRY_USAGE_LINE}\n`);
    return { reason: 'the command was not understood; the line with "Usage" shows how to write it.', exitCode: EXIT_USAGE };
  }

  const gitVersion = await runGit(settings.checkoutRoot, ['--version']);
  if (gitVersion.exitCode !== 0) {
    return failed(`Git is not installed or does not work (${gitProblem(gitVersion)}).`);
  }
  for (const branch of args.branches) {
    if (!(await isBranchName(settings.checkoutRoot, branch))) {
      return { reason: `"${printableLine(branch, { maxLength: 300 })}" is not a branch name.`, exitCode: EXIT_USAGE };
    }
  }
  const realAddress = await readRealAddress(settings.checkoutRoot, settings.address);
  if (realAddress !== settings.address) {
    // The other address is not shown: a GitHub token is often kept in it.
    return failed(`your Git settings send the address ${settings.address} to another place (a setting such as url.<address>.insteadOf); code from another place is not run. docs/try-on-your-mac.md shows how to find the setting.`);
  }
  const jobProblem = await findJobProblem(args.jobFolder);
  if (jobProblem !== null) {
    if (args.jobFolder === settings.extras?.defaultFolder) {
      settings.extras.howToMakeDefaultFolder.forEach(say);
    }
    return failed(jobProblem);
  }
  const opened = await openTriedCopy(settings.checkoutRoot);
  if (!opened.ok) {
    return failed(opened.problem);
  }
  const lock = takeLoopLock(join(opened.copy.stateFolder, 'lock'));
  if (lock === null) {
    return failed('this command is already running for this repository, perhaps in another terminal window.');
  }

  try {
    if (!(await isPortFree(args.port))) {
      return failed(`port ${args.port} is in use, perhaps by a page that is still open; end that program or choose another port with --port.`);
    }
    say(describeBranches(args.branches));
    say(`Only code from ${settings.address} is run. Looking for a push every ${settings.intervalMs / 1000} seconds.`);
    say(`For other commands in this version: cd ${shellWord(opened.copy.path)}`);
    say('Press Ctrl-C to stop.');
    settings.extras?.onStart(say, stop);
    const problem = await runTryLoop({ ...args, ...settings, copy: opened.copy, now: () => new Date(), say, onOutput: (chunk) => process.stdout.write(chunk), stop });
    return problem === null ? null : failed(problem);
  } finally {
    lock.release();
  }
}

function describeBranches(branches: string[]): string {
  const shown = branches.map((branch) => printableLine(branch, { maxLength: 300 }));
  if (shown.length === 1) {
    return `Following only the branch ${shown[0]}`;
  }
  return `Following the branches ${shown.join(' and ')}; the one with the newest commit is run.`;
}

// The `script` command checks the files too, but the loop would take its refusal for a fault in
// the pushed code and wait for a push that cannot help.
async function findJobProblem(jobFolder: string): Promise<string | null> {
  for (const name of ['deck.json', 'plan.json']) {
    const found = await stat(join(jobFolder, name)).catch(() => null);
    if (found === null || !found.isFile()) {
      return `${printableLine(jobFolder, { maxLength: 300 })} is not a job folder: it has no ${name}.`;
    }
  }
  return null;
}

function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

// The path as it can be pasted after `cd`, also when it has spaces in it.
function shellWord(path: string): string {
  const shown = printableLine(path, { maxLength: 300 });
  return /^[\w./-]+$/.test(shown) ? shown : `'${shown.replaceAll("'", "'\\''")}'`;
}
