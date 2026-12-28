// Trace files in a plain folder, which may be one that another program shares or copies.
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { writeFileAtomically } from '../../media-executor/src/job-files.ts';
import { TraceStoreError, readAtMost, requireTraceFileName } from './trace-store.ts';
import type { TraceFileContent, TraceStore } from './trace-store.ts';

// What writeFileAtomically calls a file that is not complete yet.
const UNFINISHED_NAME = /\.json\.[0-9a-f]{12}\.tmp$/;

// A link is not followed, and opening a pipe does not wait for a writer. Windows has neither flag.
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
// Opening a link, or a socket.
const NOT_A_FILE_CODES: readonly string[] = ['ELOOP', 'EMLINK', 'ENXIO', 'EOPNOTSUPP'];

function errorCode(error: unknown): string {
  return error instanceof Error && 'code' in error ? String(error.code) : 'unknown error';
}

async function readRegularFile(path: string, maxBytes: number): Promise<TraceFileContent> {
  const file = await open(path, OPEN_FLAGS);
  try {
    // Checked once it is open, because the name may lead to something else by now.
    const status = await file.stat();
    if (!status.isFile()) {
      return { kind: 'not-a-file' };
    }
    const bytes = await readAtMost(file.createReadStream({ autoClose: false }), maxBytes);
    return bytes === 'too-large' ? { kind: 'too-large' } : { kind: 'bytes', bytes };
  } finally {
    await file.close();
  }
}

export function createFolderStore(folder: string): TraceStore {
  // Links in the path stay as they are: the folder may not be there yet, and its address must
  // not change when it appears.
  const address = resolve(folder);

  function failed(doing: string, error: unknown): TraceStoreError {
    return new TraceStoreError('unavailable', `Cannot ${doing} the trace folder ${address} (${errorCode(error)}).`);
  }

  return {
    address,

    async checkSetup() {
      // A folder that is missing is made by put, and any other problem may pass.
      const problem = await stat(address).then(
        (status) => (status.isDirectory() ? null : 'ENOTDIR'),
        (error: unknown) => errorCode(error),
      );
      if (problem === 'ENOTDIR') {
        throw new TraceStoreError('setup', `The trace storage ${address} is not a folder.`);
      }
    },

    // The finished file replaces whatever has its name, so a link there is not followed.
    async put(name, bytes) {
      requireTraceFileName(name);
      try {
        // Traces can hold the deck's text, so a new folder is for its owner only.
        await mkdir(address, { recursive: true, mode: 0o700 });
        await writeFileAtomically(join(address, name), bytes);
      } catch (error) {
        throw failed('write to', error);
      }
    },

    async list() {
      try {
        const entries = await readdir(address, { withFileTypes: true });
        const files = entries.filter((entry) => !entry.isDirectory());
        return files.map((entry) => entry.name).filter((name) => !UNFINISHED_NAME.test(name));
      } catch (error) {
        throw failed('read', error);
      }
    },

    // Every link is refused, not only one that leads outside: put never makes one.
    async get(name, maxBytes): Promise<TraceFileContent> {
      requireTraceFileName(name);
      const path = join(address, name);
      try {
        if (!(await lstat(path)).isFile()) {
          return { kind: 'not-a-file' };
        }
        return await readRegularFile(path, maxBytes);
      } catch (error) {
        const code = errorCode(error);
        if (code === 'ENOENT') {
          return { kind: 'missing' };
        }
        if (NOT_A_FILE_CODES.includes(code)) {
          return { kind: 'not-a-file' };
        }
        throw failed(`read ${name} in`, error);
      }
    },
  };
}
