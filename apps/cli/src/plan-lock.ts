// One command at a time may change plan.json. A command that reads the plan, works, and then
// replaces it runs inside `withPlanLock`; a second one is refused, so neither can overwrite
// the other's result. The lock is a file next to plan.json that only one process can create.
import { closeSync, openSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { fileSystemError } from './plan-files.ts';

export interface PlanLockIssue {
  code: 'plan_locked' | 'plan_not_lockable';
  message: string;
}
export type PlanLockResult<T> = { ok: true; value: T } | { ok: false; issue: PlanLockIssue };

const ENDING_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

export function planLockPath(folder: string): string {
  return join(folder, 'plan.json.lock');
}

// The flag 'wx' creates the file or fails when it exists, in one step of the file system.
function createLockFile(path: string): PlanLockIssue | null {
  try {
    const file = openSync(path, 'wx');
    writeProcessId(path, file);
    return null;
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    if (fileError.code === 'EEXIST') {
      const message = `Another command is changing plan.json (${path} exists); wait for it to end, or delete that file if no command is running.`;
      return { code: 'plan_locked', message };
    }
    return { code: 'plan_not_lockable', message: `Cannot lock plan.json: ${path} (${fileError.code})` };
  }
}

// The process id is only for a person who finds the file. On a full disk the file can be created
// but not written. It is this command's own file, so it is removed: left behind, it would block
// every later command.
function writeProcessId(path: string, file: number): void {
  let isWritten = false;
  try {
    writeSync(file, `${process.pid}\n`);
    isWritten = true;
  } finally {
    closeSync(file);
    if (!isWritten) {
      rmSync(path, { force: true });
    }
  }
}

// Runs `work` while holding the lock, and removes the lock however the work ends: a result, an
// error, process.exit, or a signal such as Ctrl-C. Only a kill -9, a crash of Node itself or a
// power loss leaves it behind; the refusal then says which file to delete.
export async function withPlanLock<T>(folder: string, work: () => Promise<T>): Promise<PlanLockResult<T>> {
  const path = planLockPath(folder);
  const issue = createLockFile(path);
  if (issue !== null) {
    return { ok: false, issue };
  }

  // Synchronous, because nothing asynchronous runs any more while the process ends.
  const removeLock = () => rmSync(path, { force: true });
  // With a listener Node no longer ends the process on the signal, so it is sent again once
  // the listener is gone. The process then ends as it would have without a lock.
  const removeLockAndEnd = (signal: NodeJS.Signals) => {
    removeLock();
    stopListening();
    process.kill(process.pid, signal);
  };
  const stopListening = () => {
    process.off('exit', removeLock);
    ENDING_SIGNALS.forEach((signal) => process.off(signal, removeLockAndEnd));
  };
  process.on('exit', removeLock);
  ENDING_SIGNALS.forEach((signal) => process.on(signal, removeLockAndEnd));

  try {
    return { ok: true, value: await work() };
  } finally {
    stopListening();
    removeLock();
  }
}
