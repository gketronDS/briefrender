// Runs a native program (FFmpeg, ffprobe) carefully (D20): an argument list and never a shell,
// standard input closed, a time limit, and a typed result for every way it can end.
import { spawn } from 'node:child_process';
import type { ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import { programSearchPath } from './program-search-path.ts';

export type ProgramRun =
  | { outcome: 'finished'; stdout: string; stderr: string }
  | { outcome: 'missing' }
  | { outcome: 'timed_out'; timeoutMs: number }
  | { outcome: 'interrupted' }
  | { outcome: 'exited'; exitCode: number; stderr: string }
  | { outcome: 'signalled'; signal: string; stderr: string }
  | { outcome: 'not_started'; reason: string };

export interface RunOptions {
  timeoutMs: number;
  // Standard output kept, at most; the rest is dropped. Default 1 MiB.
  maxStdoutBytes?: number;
  // Aborting this stops the program, for example on Ctrl-C.
  signal?: AbortSignal | undefined;
}

const DEFAULT_MAX_STDOUT_BYTES = 1024 * 1024;
// Only the end of standard error is kept: FFmpeg prints the reason it stopped last.
const STDERR_KEPT_CHARACTERS = 4000;
// How a program was stopped by this process.
type StoppedRun = Extract<ProgramRun, { outcome: 'timed_out' | 'interrupted' }>;

// A program that ignores SIGTERM is killed this long after it.
const KILL_GRACE_MS = 2000;

type StartedProgram = ChildProcessByStdio<null, Readable, Readable>;

// stdin 'ignore' gives the program an empty, closed standard input. The environment is
// PATH alone: FFmpeg reads pictures it cannot trust, so it must not inherit a provider key
// set for the plan step, nor variables such as FFREPORT that change what FFmpeg does.
function startProgram(program: string, args: string[]): StartedProgram | { outcome: 'not_started'; reason: string } {
  const environment = { PATH: programSearchPath() };
  try {
    return spawn(program, args, { stdio: ['ignore', 'pipe', 'pipe'], shell: false, env: environment });
  } catch (error) {
    // Node reports most failures as an 'error' event, but throws for some, such as no memory left.
    return { outcome: 'not_started', reason: error instanceof Error && 'code' in error ? String(error.code) : 'unexpected error' };
  }
}

export function runNativeProgram(program: string, args: string[], options: RunOptions): Promise<ProgramRun> {
  const maxStdoutBytes = options.maxStdoutBytes ?? DEFAULT_MAX_STDOUT_BYTES;
  if (options.signal?.aborted === true) {
    return Promise.resolve({ outcome: 'interrupted' });
  }
  const child = startProgram(program, args);
  if ('outcome' in child) {
    return Promise.resolve(child);
  }
  return new Promise((resolve) => {
    let settled = false;
    const settle = (run: ProgramRun): void => {
      if (!settled) {
        settled = true;
        clearTimeout(terminateTimer);
        clearTimeout(killTimer);
        options.signal?.removeEventListener('abort', interrupt);
        resolve(run);
      }
    };

    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      const room = maxStdoutBytes - stdoutBytes;
      if (room > 0) {
        const kept = chunk.subarray(0, room);
        stdoutChunks.push(kept);
        stdoutBytes += kept.length;
      }
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_KEPT_CHARACTERS);
    });

    // The time limit is kept here rather than with spawn's own `timeout` option, so the
    // result can say it was the time limit (not some other SIGTERM) that stopped the program.
    let stopped: StoppedRun | null = null;
    let killTimer: NodeJS.Timeout | undefined;
    // A helper that the program started may live on and hold the output pipes open. Node would not
    // end before that helper does, so this process lets go of the pipes.
    const settleStopped = (reason: StoppedRun): void => {
      child.stdout.destroy();
      child.stderr.destroy();
      settle(reason);
    };
    const stop = (reason: StoppedRun): void => {
      if (stopped === null) {
        stopped = reason;
        const hasExited = child.exitCode !== null || child.signalCode !== null;
        if (hasExited) {
          // Only a helper still holds the pipes: 'exit' has been, and 'close' may never come.
          settleStopped(reason);
          return;
        }
        child.kill('SIGTERM');
        killTimer = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
      }
    };
    const terminateTimer = setTimeout(() => stop({ outcome: 'timed_out', timeoutMs: options.timeoutMs }), options.timeoutMs);
    const interrupt = (): void => stop({ outcome: 'interrupted' });
    options.signal?.addEventListener('abort', interrupt);

    child.on('error', (error: NodeJS.ErrnoException) => {
      // ENOENT: no such program on PATH (or at the path given).
      if (error.code === 'ENOENT') {
        settle({ outcome: 'missing' });
      } else {
        settle({ outcome: 'not_started', reason: error.code ?? error.message });
      }
    });

    // Once it is stopped, 'exit' is enough: a child process the program started could keep
    // the output pipes open, and 'close' would wait for it.
    child.on('exit', () => {
      if (stopped !== null) {
        settleStopped(stopped);
      }
    });

    // 'close' comes after the output pipes are drained, so stdout and stderr are complete.
    child.on('close', (exitCode, signal) => {
      if (stopped !== null) {
        settle(stopped);
      } else if (signal !== null) {
        settle({ outcome: 'signalled', signal, stderr });
      } else if (exitCode !== 0) {
        settle({ outcome: 'exited', exitCode: exitCode ?? -1, stderr });
      } else {
        settle({ outcome: 'finished', stdout: Buffer.concat(stdoutChunks).toString('utf8'), stderr });
      }
    });
  });
}
