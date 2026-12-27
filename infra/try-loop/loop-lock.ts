// Lets only one loop run in a repository.
//
// A lock file with a process id would stay behind after a crash, and after a restart of the Mac
// the same id can belong to another program. So the lock is one that the system itself gives up
// when the process ends, however it ends. Node offers no such file lock directly, but SQLite
// takes one when it begins an exclusive transaction. Nothing is ever stored in the file.
import { DatabaseSync } from 'node:sqlite';

const SQLITE_BUSY = 5;

export interface LoopLock {
  release(): void;
}

// Null when another loop holds the lock.
export function takeLoopLock(path: string): LoopLock | null {
  const database = new DatabaseSync(path);
  try {
    database.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    database.close();
    if (error instanceof Error && 'errcode' in error && error.errcode === SQLITE_BUSY) {
      return null;
    }
    throw error;
  }
  return { release: () => database.close() };
}
