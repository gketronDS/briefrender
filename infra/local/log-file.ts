// The log of the background loop: ~/briefrender.log, and the one before it with .1 at the end.
import { chmodSync, closeSync, copyFileSync, fstatSync, openSync, readSync, statSync, truncateSync } from 'node:fs';
import { homedir } from 'node:os';
import { shellWord } from '../try-loop/shell-word.ts';

const MAX_LOG_BYTES = 5_000_000;
// What the page prints can name the user's files, so only the user can read it.
const ONLY_THE_USER = 0o600;

// Moves what is in the log to the earlier log. The file itself stays and is emptied, so that a
// `tail -f` that is still open goes on.
function startAgain(path: string): void {
  const earlier = `${path}.1`;
  // Made first, so that it is private before anything is in it.
  closeSync(openSync(earlier, 'a', ONLY_THE_USER));
  chmodSync(earlier, ONLY_THE_USER);
  copyFileSync(path, earlier);
  truncateSync(path);
}

// Returns the open log, which is empty.
export function openNewLog(path: string): number {
  // 'a': always written at the end, also after the file was emptied.
  const log = openSync(path, 'a', ONLY_THE_USER);
  chmodSync(path, ONLY_THE_USER);
  if (fstatSync(log).size > 0) {
    startAgain(path);
  }
  return log;
}

export function keepLogSmall(path: string, maxBytes = MAX_LOG_BYTES): void {
  try {
    if (statSync(path).size > maxBytes) {
      startAgain(path);
    }
  } catch {
    // The user deleted the log, or the disk is full. The page matters more.
  }
}

// The path as it can be pasted into a command.
export function shownLogPath(path: string): string {
  const home = `${homedir()}/`;
  return path.startsWith(home) ? `~/${shellWord(path.slice(home.length))}` : shellWord(path);
}

// Shows on the terminal what is added to the log.
export class LogFollower {
  private readonly path: string;
  private position: number;

  constructor(path: string, from: 'start' | 'end') {
    this.path = path;
    this.position = from === 'start' ? 0 : (statSync(path, { throwIfNoEntry: false })?.size ?? 0);
  }

  showNew(): void {
    let log;
    try {
      log = openSync(this.path, 'r');
    } catch {
      return;
    }
    try {
      const { size } = fstatSync(log);
      if (size < this.position) {
        this.position = 0;
      }
      const added = Buffer.alloc(size - this.position);
      const byteCount = readSync(log, added, 0, added.length, this.position);
      this.position += byteCount;
      process.stdout.write(added.subarray(0, byteCount));
    } finally {
      closeSync(log);
    }
  }
}
