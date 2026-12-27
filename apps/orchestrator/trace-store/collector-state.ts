// What the collector remembers on its own computer: which files of one store it has already
// dealt with for one Langfuse server. Langfuse does not reliably remove repeats, so this list
// is what keeps a file from being loaded twice. The store is only ever read.
import { createHash } from 'node:crypto';
import { closeSync, constants, openSync, rmSync, writeSync } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { writeFileAtomically } from '../../media-executor/src/job-files.ts';
import { isTraceFileName, readAtMost } from './trace-store.ts';

const FileOutcomeSchema = z.enum(['loaded', 'rejected', 'not-a-trace-file']);
export type FileOutcome = z.infer<typeof FileOutcomeSchema>;
// By file name.
export type HandledFiles = Map<string, FileOutcome>;

const StateFileSchema = z.object({
  version: z.literal(1),
  store: z.string(),
  server: z.string(),
  files: z.array(z.tuple([z.string().refine(isTraceFileName), FileOutcomeSchema])),
});

// Room for about half a million names.
const MAX_STATE_BYTES = 50 * 1024 * 1024;

// The message is one plain sentence. The collector stops at such an error, also when it keeps
// watching: without its list it would load the same files again and again.
export class CollectorStateError extends Error {}

export interface CollectorState {
  readonly path: string;
  read(): Promise<HandledFiles>;
  write(files: HandledFiles): Promise<void>;
  // Runs `work` as the only collector for this list, or throws a CollectorStateError.
  whileLocked<Result>(work: () => Promise<Result>): Promise<Result>;
}

function errorCode(error: unknown): string {
  return error instanceof Error && 'code' in error ? String(error.code) : 'unknown error';
}

// The flag 'wx' creates the file or fails when it exists, in one step of the file system. The
// process id inside is only for a person who finds the file.
function createLockFile(path: string): void {
  const file = openSync(path, 'wx', 0o600);
  try {
    writeSync(file, `${process.pid}\n`);
  } catch (error) {
    // On a full disk the file is there but empty. It is ours, and would block every later run.
    rmSync(path, { force: true });
    throw error;
  } finally {
    closeSync(file);
  }
}

export function openCollectorState(folder: string, store: string, server: string): CollectorState {
  // One list for each pair: a file loaded into one server is still new to another.
  const pairId = createHash('sha256').update(JSON.stringify([store, server])).digest('hex').slice(0, 32);
  const path = join(folder, `${pairId}.json`);
  const lockPath = join(folder, `${pairId}.lock`);

  function unusable(reason: string): CollectorStateError {
    return new CollectorStateError(`Cannot use the list of loaded traces ${path} (${reason}). If you delete it, every trace still in the storage is loaded once more.`);
  }

  async function readBytes(): Promise<Uint8Array | 'too-large' | 'missing'> {
    try {
      const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
      try {
        return await readAtMost(file.createReadStream({ autoClose: false }), MAX_STATE_BYTES);
      } finally {
        await file.close();
      }
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        return 'missing';
      }
      throw unusable(errorCode(error));
    }
  }

  async function read(): Promise<HandledFiles> {
    const bytes = await readBytes();
    if (bytes === 'missing') {
      return new Map();
    }
    if (bytes === 'too-large') {
      throw unusable('it is too large');
    }
    let value: unknown;
    try {
      value = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw unusable('it is damaged');
    }
    // A damaged list is not taken for an empty one, which would load everything twice.
    const parsed = StateFileSchema.safeParse(value);
    if (!parsed.success || parsed.data.store !== store || parsed.data.server !== server) {
      throw unusable('it is damaged');
    }
    return new Map(parsed.data.files);
  }

  async function write(files: HandledFiles): Promise<void> {
    const content = { version: 1, store, server, files: [...files] };
    try {
      await writeFileAtomically(path, `${JSON.stringify(content)}\n`);
    } catch (error) {
      throw new CollectorStateError(`Cannot write the list of loaded traces ${path} (${errorCode(error)}), so nothing more is loaded.`);
    }
  }

  async function whileLocked<Result>(work: () => Promise<Result>): Promise<Result> {
    try {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      createLockFile(lockPath);
    } catch (error) {
      // Never taken over, also when its process has ended: two collectors that both found an
      // old lock could otherwise both go on.
      const isLocked = errorCode(error) === 'EEXIST';
      throw new CollectorStateError(
        isLocked
          ? `Another collector is loading these traces into this server (${lockPath} exists); wait for it to end, or delete that file if no collector is running.`
          : `Cannot create ${lockPath} (${errorCode(error)}).`,
      );
    }
    // Synchronous, because nothing asynchronous runs any more while the process ends. The
    // signals are the command's to listen for: it lets the current file finish first.
    const removeLock = () => rmSync(lockPath, { force: true });
    process.on('exit', removeLock);
    try {
      return await work();
    } finally {
      process.off('exit', removeLock);
      removeLock();
    }
  }

  return { path, read, write, whileLocked };
}
