// What the collector remembers on its own computer: which files of one store it has already
// dealt with for one Langfuse server. Langfuse does not reliably remove repeats, so this list
// is what keeps a file from being loaded twice. The store is only ever read.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { writeFileAtomically } from '../../media-executor/src/job-files.ts';
import { tryToLock } from './collector-lock.ts';
import { isTraceFileName, readAtMost } from './trace-store.ts';

const FileOutcomeSchema = z.enum(['loaded', 'rejected', 'not-a-trace-file', 'no-answer']);
export type FileOutcome = z.infer<typeof FileOutcomeSchema>;
// By file name.
export type HandledFiles = Map<string, FileOutcome>;
const FailingFileSchema = z.object({
  // In how many rounds this file failed and yet another one did not.
  failedAlone: z.int().min(0),
  // How often it was sent without an answer. Each time may have recorded it.
  unanswered: z.int().min(0),
});
export type FailingFile = z.infer<typeof FailingFileSchema>;
// Files that could not be read or that Langfuse has not taken yet, the one tried longest ago first.
export type FailingFiles = Map<string, FailingFile>;

export interface CollectorMemory {
  handled: HandledFiles;
  failing: FailingFiles;
}

const TraceFileNameSchema = z.string().refine(isTraceFileName);

const StateFileSchema = z.object({
  version: z.literal(1),
  store: z.string(),
  server: z.string(),
  files: z.array(z.tuple([TraceFileNameSchema, FileOutcomeSchema])),
  failing: z.array(z.tuple([TraceFileNameSchema, FailingFileSchema])),
});

// Room for about half a million names.
const MAX_STATE_BYTES = 50 * 1024 * 1024;

// The message is one plain sentence. The collector stops at such an error, also when it keeps
// watching: without its list it would load the same files again and again.
export class CollectorStateError extends Error {}

export interface CollectorState {
  readonly path: string;
  read(): Promise<CollectorMemory>;
  write(memory: CollectorMemory): Promise<void>;
  // Runs `work` as the only collector for this list, or throws a CollectorStateError.
  whileLocked<Result>(work: () => Promise<Result>): Promise<Result>;
}

function errorCode(error: unknown): string {
  return error instanceof Error && 'code' in error ? String(error.code) : 'unknown error';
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

  async function read(): Promise<CollectorMemory> {
    const bytes = await readBytes();
    if (bytes === 'missing') {
      return { handled: new Map(), failing: new Map() };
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
    return { handled: new Map(parsed.data.files), failing: new Map(parsed.data.failing) };
  }

  async function write(memory: CollectorMemory): Promise<void> {
    const content = { version: 1, store, server, files: [...memory.handled], failing: [...memory.failing] };
    try {
      await writeFileAtomically(path, `${JSON.stringify(content)}\n`, { toDisk: true });
    } catch (error) {
      throw new CollectorStateError(`Cannot write the list of loaded traces ${path} (${errorCode(error)}), so nothing more is loaded.`);
    }
  }

  function notLockable(): CollectorStateError {
    return new CollectorStateError(
      `Cannot lock the list of loaded traces with ${lockPath}. Delete that file if no collector is running, and make sure that you may write in its folder.`,
    );
  }

  async function whileLocked<Result>(work: () => Promise<Result>): Promise<Result> {
    try {
      await mkdir(folder, { recursive: true, mode: 0o700 });
    } catch {
      throw notLockable();
    }
    const lock = tryToLock(lockPath);
    if (lock.kind === 'not-lockable') {
      throw notLockable();
    }
    if (lock.kind === 'held-by-another') {
      throw new CollectorStateError(
        `Another collector on this computer is loading these traces into this server, and holds ${lockPath}. End it first, or let it do the work.`,
      );
    }
    try {
      return await work();
    } finally {
      lock.release();
    }
  }

  return { path, read, write, whileLocked };
}
