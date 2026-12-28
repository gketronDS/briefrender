// One change of takes.json at a time, also when two script editors are open on one folder. Each
// reads the list, adds to it and writes it back, so without this one could drop a line that the
// other has just written. It is held only for that: not during an upload or a voice run.
import { open, rm } from 'node:fs/promises';
import { join } from 'node:path';

const LOCK_FILE = 'takes.lock';
const WAIT_MS = 10_000;
const PAUSE_BETWEEN_TRIES_MS = 25;

const STILL_HELD = {
  problem: `Another script editor is changing the list of takes, or was stopped while it did, so nothing was saved. If no other editor is open on this folder, delete the file ${LOCK_FILE} there and try again.`,
};

// False when another program holds the lock. The flag 'wx' creates the file or fails when it
// exists, in one step of the file system.
async function tryToLock(path: string): Promise<boolean> {
  try {
    await (await open(path, 'wx')).close();
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      return false;
    }
    throw error;
  }
}

// Waits a while for another program to finish. A lock that a killed program left is never taken
// over: that cannot be told from one that is still in use on another computer.
export async function withTakesLock<Result>(realJobFolder: string, work: () => Promise<Result>, waitMs = WAIT_MS): Promise<Result | { problem: string }> {
  const path = join(realJobFolder, LOCK_FILE);
  const giveUpAt = Date.now() + waitMs;
  while (!(await tryToLock(path))) {
    if (Date.now() >= giveUpAt) {
      return STILL_HELD;
    }
    await new Promise((resolve) => setTimeout(resolve, PAUSE_BETWEEN_TRIES_MS));
  }
  try {
    return await work();
  } finally {
    await rm(path, { force: true });
  }
}
