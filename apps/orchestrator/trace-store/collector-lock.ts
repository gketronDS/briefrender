// One collector at a time for each list. A file that only exists while a collector runs
// (voice-lock.ts, plan-lock.ts) is left behind by a power loss, and would then stop a collector
// that nobody watches until a person deletes it. Its process id does not help: after a restart
// another program may have that number, and two collectors that both find an old file could both
// take it over.
//
// So the operating system holds this lock. Node has no call for that, but SQLite, which comes
// with Node, takes such a lock on its database file. The system lets go of it the moment the
// process ends, however it ends, and gives it to one process only. The file itself stays, empty,
// and means nothing.
import type { DatabaseSync } from 'node:sqlite';

export type LockAttempt = { kind: 'locked'; release: () => void } | { kind: 'held-by-another' } | { kind: 'not-lockable' };

// Two that start in the same moment can get in each other's way; this lets one of them win.
const WAIT_FOR_LOCK_MS = 1_000;
const SQLITE_BUSY = 5;

// Node 22 prints a warning when SQLite is first loaded, because its functions may still change.
// That is no news for the person at the terminal. Every other warning is passed on.
function loadSqlite(): typeof import('node:sqlite') {
  const originalEmit = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    const isAboutSqlite = String(warning).startsWith('SQLite is an experimental feature');
    if (!isAboutSqlite) {
      Reflect.apply(originalEmit, process, [warning, ...rest]);
    }
  }) as typeof process.emitWarning;
  try {
    return process.getBuiltinModule('node:sqlite');
  } finally {
    process.emitWarning = originalEmit;
  }
}

function isBusy(error: unknown): boolean {
  const code = error instanceof Error && 'errcode' in error ? error.errcode : undefined;
  // The lowest byte is the kind of error; the others say more about it.
  return typeof code === 'number' && (code & 0xff) === SQLITE_BUSY;
}

// Synchronous, and so stops the program for up to WAIT_FOR_LOCK_MS. Nothing else runs yet.
export function tryToLock(path: string): LockAttempt {
  const { DatabaseSync } = loadSqlite();
  let database: DatabaseSync | undefined;
  try {
    database = new DatabaseSync(path);
    database.exec(`PRAGMA busy_timeout = ${WAIT_FOR_LOCK_MS}`);
    // Nothing is ever written, so no second file is needed to undo it.
    database.exec('PRAGMA journal_mode = MEMORY');
    database.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    database?.close();
    return { kind: isBusy(error) ? 'held-by-another' : 'not-lockable' };
  }
  const holder = database;
  return { kind: 'locked', release: () => holder.close() };
}
