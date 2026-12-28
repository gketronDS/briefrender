// Starts other programs, each in a process group of its own.
//
// A terminal sends Ctrl-C to every process of the group in front. In their own groups the
// children do not get it, so a Git command is never cut off half-way, and only the loop decides
// when the page stops.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';

// Groups that may be killed at any time without harm: the page, npm, and a look at GitHub. A Git
// command that writes is not among them; it ends by itself within moments.
const killableGroups = new Set<number>();

export function killGroup(groupId: number, signal: NodeJS.Signals): void {
  try {
    // A negative id means the whole group.
    process.kill(-groupId, signal);
  } catch {
    // The group has ended.
  }
}

// Synchronous, so that it also works while the process is ending.
export function killRunningGroups(): void {
  killableGroups.forEach((groupId) => killGroup(groupId, 'SIGKILL'));
}

export interface StartOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  isKillable: boolean;
  // Given to the program on its standard input.
  input?: string;
}

export function startInOwnGroup(program: string, args: string[], options: StartOptions): ChildProcess {
  const child = spawn(program, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    detached: true,
  });
  // An error here means that the program has ended without reading; its exit code tells.
  child.stdin?.on('error', () => {});
  child.stdin?.end(options.input);
  const groupId = child.pid;
  if (groupId !== undefined && options.isKillable) {
    killableGroups.add(groupId);
    child.once('exit', () => {
      // Whatever the program itself started and left behind ends with it.
      killGroup(groupId, 'SIGKILL');
      killableGroups.delete(groupId);
    });
  }
  return child;
}

export interface ProgramResult {
  // Null when the program could not be started or was ended by a signal.
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

export interface RunOptions extends StartOptions {
  // Ends the program early; only for a killable one.
  stop?: AbortSignal;
  // Ends it too when it takes longer than this.
  limitMs?: number;
  onOutput?: (chunk: Buffer) => void;
}

// Runs a program to its end. Never throws.
export function runProgram(program: string, args: string[], options: RunOptions): Promise<ProgramResult> {
  return new Promise((resolve) => {
    if (options.stop?.aborted) {
      resolve({ exitCode: null, stdout: '', stderr: 'stopped' });
      return;
    }
    const child = startInOwnGroup(program, args, options);
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout.push(chunk);
      options.onOutput?.(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr.push(chunk);
      options.onOutput?.(chunk);
    });

    const endEarly = () => {
      if (child.pid !== undefined) {
        killGroup(child.pid, 'SIGKILL');
      }
    };
    options.stop?.addEventListener('abort', endEarly);
    const limit = options.limitMs === undefined ? undefined : setTimeout(endEarly, options.limitMs);
    const finish = (exitCode: number | null, problem = '') => {
      options.stop?.removeEventListener('abort', endEarly);
      clearTimeout(limit);
      const errorText = Buffer.concat(stderr).toString('utf8') + problem;
      resolve({ exitCode, stdout: Buffer.concat(stdout).toString('utf8'), stderr: errorText });
    };
    child.once('error', (error) => finish(null, error.message));
    child.once('close', (exitCode) => finish(exitCode));
  });
}
