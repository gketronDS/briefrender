// One command at a time may change plan.json. A command that reads the plan, works, and then
// replaces it runs inside `withPlanLock`; a second one is refused, so neither can overwrite
// the other's result. The lock is a file next to plan.json that only one process can create.
import { rmSync, writeFileSync } from 'node:fs';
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

// The flag 'wx' creates the file or fails when it exists, in one step of the file system. The
// process id inside is only for a person who finds the file.
function createLockFile(path: string): PlanLockIssue | null {
  try {
    writeFileSync(path, `${process.pid}\n`, { flag: 'wx' });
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
  // A paid plan run listens for the same signals itself: it still has its cost record to write
  // and then ends on its own, so the lock stays until then and the signal is left to it.
  const removeLockAndEnd = (signal: NodeJS.Signals) => {
    const isHandledElsewhere = process.listenerCount(signal) > 1;
    if (isHandledElsewhere) {
      return;
    }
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
