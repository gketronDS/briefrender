// Lets only one loop run in a repository, and tells other commands about the one that runs.
//
// A lock file with a process id would stay behind after a crash, and after a restart of the Mac
// the same id can belong to another program. So the lock is one that the system itself gives up
// when the process ends, however it ends. Node offers no such file lock directly, but SQLite
// takes one when it begins an exclusive transaction. Nothing is ever stored in that file.
//
// The loop describes itself in a second file, loop.json. It counts only while the lock is held.
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SQLITE_BUSY = 5;
const GUARD_WAIT_MS = 10_000;

export interface ServiceState {
  name: string;
  state: 'starting' | 'answers' | 'problem';
  // Docker has accepted its start, so it runs or soon will.
  isAccepted: boolean;
  // What the user was told about it last.
  line: string;
}

export interface LoopStatus {
  processId: number;
  // Started by `npm run on`; otherwise it runs in some terminal window.
  isInBackground: boolean;
  page: 'starting' | 'running' | 'not running' | 'ending';
  port: number;
  services: ServiceState[];
}

export interface LoopLock {
  update(change: Partial<LoopStatus>): void;
  release(): void;
}

// `status` is null for a loop of an older version of this command, which wrote nothing down.
export type LoopLook = { isOn: false } | { isOn: true; status: LoopStatus | null };

// Null when another process has the file.
function lockFile(path: string, waitMs = 0): DatabaseSync | null {
  const database = new DatabaseSync(path);
  try {
    database.exec(`PRAGMA busy_timeout = ${waitMs}`);
    database.exec('BEGIN EXCLUSIVE');
    return database;
  } catch (error) {
    database.close();
    if (error instanceof Error && 'errcode' in error && error.errcode === SQLITE_BUSY) {
      return null;
    }
    throw error;
  }
}

// Only one process at a time is in here, and only for moments. So whoever finds the lock held
// also finds the description its holder wrote, never the one left by a loop that crashed. And
// looking, which takes the lock for a moment, is never in the way of a loop that starts.
function guarded<T>(stateFolder: string, action: () => T): T {
  const guard = lockFile(join(stateFolder, 'guard'), GUARD_WAIT_MS);
  if (guard === null) {
    throw new Error('another command of the loop does not finish');
  }
  try {
    return action();
  } finally {
    guard.close();
  }
}

// Null when another loop holds the lock.
export function takeLoopLock(stateFolder: string, firstStatus: LoopStatus): LoopLock | null {
  const statusPath = join(stateFolder, 'loop.json');
  let status = firstStatus;
  let isReleased = false;
  const write = () => {
    // Renamed into place, so that nobody reads half a file.
    writeFileSync(`${statusPath}.new`, JSON.stringify(status), { mode: 0o600 });
    renameSync(`${statusPath}.new`, statusPath);
  };

  return guarded(stateFolder, () => {
    const lock = lockFile(join(stateFolder, 'lock'));
    if (lock === null) {
      return null;
    }
    write();
    return {
      update(change) {
        // After the release the file may describe another loop already.
        const isNew = JSON.stringify({ ...status, ...change }) !== JSON.stringify(status);
        if (isReleased || !isNew) {
          return;
        }
        status = { ...status, ...change };
        try {
          write();
        } catch {
          // A full disk, for example. That is no reason to end the page.
        }
      },
      release() {
        isReleased = true;
        rmSync(statusPath, { force: true });
        lock.close();
      },
    };
  });
}

function look(stateFolder: string): LoopLook {
  const lock = lockFile(join(stateFolder, 'lock'));
  if (lock !== null) {
    lock.close();
    return { isOn: false };
  }
  try {
    return { isOn: true, status: JSON.parse(readFileSync(join(stateFolder, 'loop.json'), 'utf8')) as LoopStatus };
  } catch {
    return { isOn: true, status: null };
  }
}

export function lookAtLoop(stateFolder: string): LoopLook {
  return guarded(stateFolder, () => look(stateFolder));
}

// Asks the loop to end. The process id is used at once, while the lock shows that it is still
// the loop's, so it can never be another program's.
export function askLoopToEnd(stateFolder: string): LoopLook {
  return guarded(stateFolder, () => {
    const found = look(stateFolder);
    if (found.isOn && found.status !== null) {
      try {
        process.kill(found.status.processId, 'SIGTERM');
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ESRCH') {
          // It has ended by itself since the look.
          return look(stateFolder);
        }
        throw error;
      }
    }
    return found;
  });
}
