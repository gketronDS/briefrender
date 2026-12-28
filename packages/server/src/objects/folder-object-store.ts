// An ObjectStore in a local folder. A file is written under a temporary name, checked, flushed
// to disk and only then renamed, so a name in the store always holds complete, checked bytes.
import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, open, rename, rm, stat } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { ObjectStoreError } from '../ports.ts';
import type { ObjectStore, StoredObject } from '../ports.ts';

const OBJECT_KEY = /^workspaces\/[0-9a-z-]+\/objects\/([0-9a-f]{64})$/;

export function openFolderObjectStore(rootFolder: string): ObjectStore {
  if (!isAbsolute(rootFolder)) {
    throw new ObjectStoreError('storage_failed', 'The objects folder must be an absolute path.');
  }
  return {
    putFile: (object, sourcePath) => reportingFailures(async () => {
      const storedPath = pathOf(rootFolder, object);
      const source = await open(sourcePath, 'r');
      const isIntact = await copyChecked(source, storedPath, object);
      if (!isIntact) {
        throw new ObjectStoreError('content_mismatch', 'The file changed while it was being saved.');
      }
    }),
    getFile: (object, destinationPath) => reportingFailures(async () => {
      const stored = await openStored(pathOf(rootFolder, object));
      const isIntact = await copyChecked(stored, destinationPath, object);
      if (!isIntact) {
        throw new ObjectStoreError('object_damaged', 'The stored file is damaged.');
      }
    }),
    has: (object) => reportingFailures(async () => {
      const found = await stat(pathOf(rootFolder, object)).catch(nullIfMissing);
      return found !== null && found.isFile() && found.size === object.sizeBytes;
    }, 'It could not be found out whether the file is stored'),
  };
}

// The key comes from the database. Only the exact form objectKey() makes is turned into a path.
function pathOf(rootFolder: string, object: StoredObject): string {
  if (OBJECT_KEY.exec(object.key)?.[1] !== object.sha256) {
    throw new ObjectStoreError('storage_failed', 'The object has a key this store does not use.');
  }
  return join(rootFolder, object.key);
}

async function openStored(path: string): Promise<FileHandle> {
  const stored = await open(path, 'r').catch(nullIfMissing);
  if (stored === null) {
    throw new ObjectStoreError('object_missing', 'The stored file is missing.');
  }
  return stored;
}

// Copies the open file to `path` if its size and hash are the object's; closes it either way.
// The answer is false, and nothing is left at `path`, when the bytes are different.
async function copyChecked(source: FileHandle, path: string, object: StoredObject): Promise<boolean> {
  // Not made from the file's own name: that may already be as long as a disk allows.
  const partialPath = join(dirname(path), `.partial-${randomBytes(6).toString('hex')}`);
  try {
    await makeFolder(dirname(path));
    const isIntact = await copyWhileHashing(source, partialPath, object);
    if (isIntact) {
      await rename(partialPath, path);
      await flushFolder(dirname(path)); // The new name must survive a power cut too.
    }
    return isIntact;
  } finally {
    await source.close();
    await rm(partialPath, { force: true });
  }
}

async function copyWhileHashing(source: FileHandle, partialPath: string, object: StoredObject): Promise<boolean> {
  const hash = createHash('sha256');
  let sizeBytes = 0;
  const hashedPieces = async function* (pieces: AsyncIterable<Buffer>) {
    for await (const piece of pieces) {
      sizeBytes += piece.length;
      if (sizeBytes > object.sizeBytes) {
        return; // Already too long: do not copy the rest of a file that may still be growing.
      }
      hash.update(piece);
      yield piece;
    }
  };
  // `flush` sends the bytes to the disk itself before the file is closed.
  const partial = createWriteStream(partialPath, { flags: 'wx', flush: true });
  await pipeline(source.createReadStream({ autoClose: false }), hashedPieces, partial);
  return sizeBytes === object.sizeBytes && hash.digest('hex') === object.sha256;
}

// Creates the folder, and flushes the parent of every folder that is new.
async function makeFolder(folder: string): Promise<void> {
  const firstNewFolder = await mkdir(folder, { recursive: true });
  if (firstNewFolder === undefined) {
    return;
  }
  for (let current = folder; current !== dirname(firstNewFolder); current = dirname(current)) {
    await flushFolder(dirname(current));
  }
}

async function flushFolder(folder: string): Promise<void> {
  const handle = await open(folder, 'r');
  await handle.sync().finally(() => handle.close());
}

function nullIfMissing(error: NodeJS.ErrnoException): null {
  if (error.code === 'ENOENT') {
    return null;
  }
  throw error;
}

// A file system error names private paths, so only its short code is passed on.
async function reportingFailures<T>(work: () => Promise<T>, problem = 'The file could not be copied'): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ObjectStoreError) {
      throw error;
    }
    const code = (error as NodeJS.ErrnoException).code ?? 'unknown reason';
    throw new ObjectStoreError('storage_failed', `${problem} (${code}).`);
  }
}
