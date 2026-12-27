// Every Git command of the loop goes through `runGit`.
import { printableLine } from '../../packages/contracts/src/printable-text.ts';
import { gitEnvironment } from './environment.ts';
import { runProgram } from './run-program.ts';
import type { ProgramResult } from './run-program.ts';

const SAFE_SETTINGS = [
  // Hooks are programs; none may run just because a commit arrived.
  '-c', 'core.hooksPath=/dev/null',
  // Git would otherwise leave programs running in the background: a clean-up, or a file watcher.
  '-c', 'gc.auto=0',
  '-c', 'maintenance.auto=false',
  '-c', 'core.fsmonitor=false',
  // Give up on a connection that has been almost silent for 20 seconds.
  '-c', 'http.lowSpeedLimit=1000',
  '-c', 'http.lowSpeedTime=20',
];

// `early` may be given only for a command that writes nothing: it can then be cut off.
export function runGit(folder: string, args: string[], early?: { stop: AbortSignal; limitMs: number }): Promise<ProgramResult> {
  return runProgram('git', [...SAFE_SETTINGS, ...args], {
    cwd: folder,
    env: gitEnvironment(process.env),
    isKillable: early !== undefined,
    ...early,
  });
}

// The line of Git's message that says what is wrong, safe to print.
export function gitProblem(result: ProgramResult): string {
  const lines = result.stderr.split('\n').filter((line) => line.trim() !== '');
  const mainLine = lines.find((line) => /^(fatal|error):/.test(line)) ?? lines.at(-1) ?? 'Git gave no reason';
  return printableLine(mainLine.trim(), { maxLength: 300 });
}
