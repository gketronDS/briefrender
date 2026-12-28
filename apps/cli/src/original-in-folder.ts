// Puts the PowerPoint file of a saved project beside its deck, when a project is opened with it.
import { lstat, rename } from 'node:fs/promises';
import { join } from 'node:path';
import type { ObjectStore } from '../../../packages/server/src/ports.ts';
import type { KeptFile } from '../../../packages/server/src/projects/find-original.ts';
import { isUsableFileName } from '../../../packages/server/src/projects/original-file.ts';
import { fileSystemError } from './plan-files.ts';
import { planLockPath } from './plan-lock.ts';
import { PROJECT_FILE } from './project-link.ts';
import { KEPT_NAMES, UNSTORED_NAMES } from './saved-project-files.ts';

// No command writes a file with this name into a job folder.
const FALLBACK_NAME = 'original.pptx';
const NAMES_OF_A_JOB = [...KEPT_NAMES, ...UNSTORED_NAMES, PROJECT_FILE, planLockPath('')].map((name) => name.replace(/\/$/, ''));

// Gives the name the file has in the folder: the one it was kept under, or the fallback when a
// file of the project has that name or could get it later. `folder` is new, so nobody else writes
// into it. Throws an ObjectStoreError when the stored file is missing or damaged.
export async function writeOriginalInto(objects: ObjectStore, { fileName, object }: KeptFile, folder: string): Promise<string> {
  const fallbackPath = join(folder, FALLBACK_NAME);
  await objects.getFile(object, fallbackPath);
  if (!isUsableFileName(fileName) || isNameOfJobFile(fileName)) {
    return FALLBACK_NAME;
  }
  const path = join(folder, fileName);
  try {
    if (await exists(path)) {
      return FALLBACK_NAME;
    }
    await rename(fallbackPath, path);
    return fileName;
  } catch (error) {
    // The name comes from another computer and can be too long for this one.
    if (fileSystemError(error)?.code !== 'ENAMETOOLONG') throw error;
    return FALLBACK_NAME;
  }
}

// On a Mac, Deck.json and deck.json are the same file.
function isNameOfJobFile(fileName: string): boolean {
  return NAMES_OF_A_JOB.includes(fileName.toLowerCase());
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (fileSystemError(error)?.code !== 'ENOENT') throw error;
    return false;
  }
}
