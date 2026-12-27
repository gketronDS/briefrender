// Finds out whether a file can be written into a folder, without creating anything: a command
// that is refused later should leave no empty folder behind.
import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileSystemError } from './plan-files.ts';
import type { UnwritablePlace } from './plan-files.ts';

async function isDirectory(path: string): Promise<boolean> {
  return (await stat(path)).isDirectory();
}

// The folder may not exist yet. Then the nearest folder above it that does exist decides,
// because that is where the new ones would be created.
async function findUnwritableFolder(folder: string): Promise<UnwritablePlace | null> {
  let place = resolve(folder);
  while (true) {
    try {
      if (!(await isDirectory(place))) {
        return { path: place, code: 'ENOTDIR' };
      }
      await access(place, constants.W_OK | constants.X_OK);
      return null;
    } catch (error) {
      const fileError = fileSystemError(error);
      if (fileError === null) throw error;
      const parent = dirname(place);
      if (fileError.code !== 'ENOENT' || parent === place) {
        return { path: place, code: fileError.code };
      }
      place = parent;
    }
  }
}

// Where and why `fileName` cannot be written into the folder, or null when it seems it can.
// The disk can still fill up later, so the write itself needs its own error handling.
export async function findUnwritableOutput(folder: string, fileName: string): Promise<UnwritablePlace | null> {
  const unwritableFolder = await findUnwritableFolder(folder);
  if (unwritableFolder !== null) {
    return unwritableFolder;
  }
  const filePath = join(folder, fileName);
  const isOccupied = await isDirectory(filePath).catch(() => false);
  return isOccupied ? { path: filePath, code: 'EISDIR' } : null;
}
