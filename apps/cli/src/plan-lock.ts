// One command at a time may change plan.json. A command that reads the plan, works, and then
// replaces it runs inside `withPlanLock`; a second one is refused, so neither can overwrite
// the other's result. The lock is a file next to plan.json that only one process can create.
// story.json is protected in the same way, by a lock of its own.
import { closeSync, lstatSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileSystemError } from './plan-files.ts';

export interface PlanLockIssue {
  code: 'plan_locked' | 'plan_not_lockable';
  message: string;
}
export type PlanLockResult<T> = { ok: true; value: T } | { ok: false; issue: PlanLockIssue };

const ENDING_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
// A lock is created empty and gets its content a moment later. An empty one is looked at again
// for this long before it counts as a leftover. Two seconds leave room for a busy computer.
const EMPTY_LOCK_WAIT_MS = 2_000;
const EMPTY_LOCK_LOOK_EVERY_MS = 20;

type LockedFile = 'plan.json' | 'story.json';

export function planLockPath(folder: string, file: LockedFile = 'plan.json'): string {
  return join(folder, `${file}.lock`);
}

// The flag 'wx' creates the file or fails when it exists, in one step of the file system. The
// process id inside is only for a person who finds the file.
function writeLockFile(path: string): void {
  // A failure here means that the lock is not ours, so whatever is there stays.
  const lockFile = openSync(path, 'wx');
  try {
    writeFileSync(lockFile, `${process.pid}\n`);
  } catch (error) {
    // On a full disk the file is created but nothing fits into it. Left behind, it would block
    // every later command.
    rmSync(path, { force: true });
    throw error;
  } finally {
    closeSync(lockFile);
  }
}

// 'other' is a folder, a link or anything else this module never leaves in place of a lock. Only
// the kind and size are looked at, never what the file says.
function lookAtLock(path: string): 'written' | 'empty' | 'gone' | 'other' {
  try {
    const status = lstatSync(path);
    if (!status.isFile()) {
      return 'other';
    }
    return status.size > 0 ? 'written' : 'empty';
  } catch {
    // The command that held it has just ended.
    return 'gone';
  }
}

async function lockedIssue(path: string, file: LockedFile): Promise<PlanLockIssue> {
  let found = lookAtLock(path);
  // Another command may be just between creating the file and writing into it. Advice to delete
  // the file would then be wrong.
  const waitUntil = performance.now() + EMPTY_LOCK_WAIT_MS;
  while (found === 'empty' && performance.now() < waitUntil) {
    await wait(EMPTY_LOCK_LOOK_EVERY_MS);
    found = lookAtLock(path);
  }

  const isLeftover = found === 'empty' || found === 'other';
  const message = isLeftover
    ? `Cannot lock ${file}: ${path} exists but is not a complete lock file, perhaps from a command that ran on a full disk; delete it if no command is running, then run again.`
    : `Another command is changing ${file} (${path} exists); wait for it to end, or delete that file if no command is running.`;
  return { code: 'plan_locked', message };
}

async function createLockFile(path: string, file: LockedFile): Promise<PlanLockIssue | null> {
  try {
    writeLockFile(path);
    return null;
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    if (fileError.code === 'EEXIST') {
      return await lockedIssue(path, file);
    }
    return { code: 'plan_not_lockable', message: `Cannot lock ${file}: ${path} (${fileError.code})` };
  }
}

// The locks this process holds. The web app can hold several, and they share one listener for each
// signal: with one per lock, each would leave the signal to the other and the process would stay.
const heldLocks = new Set<string>();

// Synchronous, because nothing asynchronous runs any more while the process ends.
function removeHeldLocks(): void {
  heldLocks.forEach((path) => rmSync(path, { force: true }));
}

// With a listener Node no longer ends the process on the signal, so it is sent again once the
// listener is gone. The process then ends as it would have without a lock.
// A paid plan run listens for the same signals itself: it still has its cost record to write and
// then ends on its own, so the locks stay until then and the signal is left to it.
function removeLocksAndEnd(signal: NodeJS.Signals): void {
  const isHandledElsewhere = process.listenerCount(signal) > 1;
  if (isHandledElsewhere) {
    return;
  }
  removeHeldLocks();
  stopListening();
  process.kill(process.pid, signal);
}

function startListening(): void {
  process.on('exit', removeHeldLocks);
  ENDING_SIGNALS.forEach((signal) => process.on(signal, removeLocksAndEnd));
}

function stopListening(): void {
  process.off('exit', removeHeldLocks);
  ENDING_SIGNALS.forEach((signal) => process.off(signal, removeLocksAndEnd));
}

// Runs `work` while holding the lock, and removes the lock however the work ends: a result, an
// error, process.exit, or a signal such as Ctrl-C. Only a kill -9, a crash of Node itself or a
// power loss leaves it behind; the refusal then says which file to delete.
export async function withPlanLock<T>(folder: string, work: () => Promise<T>, file: LockedFile = 'plan.json'): Promise<PlanLockResult<T>> {
  const path = planLockPath(folder, file);
  const issue = await createLockFile(path, file);
  if (issue !== null) {
    return { ok: false, issue };
  }

  if (heldLocks.size === 0) {
    startListening();
  }
  heldLocks.add(path);
  try {
    return { ok: true, value: await work() };
  } finally {
    rmSync(path, { force: true });
    heldLocks.delete(path);
    if (heldLocks.size === 0) {
      stopListening();
    }
  }
}
