// Reading and writing inside a job folder whose files may be hostile: a path from a file is
// resolved and must stay inside the folder, and output is renamed into place when complete.
import { randomBytes } from 'node:crypto';
import { mkdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

// A job-relative path as its real path, which must be a file inside the job folder's real
// path. realpath follows symlinks, so a link that leads elsewhere is caught; programs are then
// given the real paths checked here.
export async function resolveJobFile(realJobFolder: string, relativePath: string): Promise<{ path: string } | 'missing' | 'outside'> {
  let realFile: string;
  try {
    realFile = await realpath(resolve(realJobFolder, relativePath));
  } catch {
    return 'missing';
  }
  if (!realFile.startsWith(realJobFolder + sep)) {
    return 'outside';
  }
  const isFile = (await stat(realFile)).isFile();
  return isFile ? { path: realFile } : 'missing';
}

// Creates a folder inside the job folder, one name at a time, and gives its real path. Each
// level is checked before the next is made, so a symlink in the way cannot lead a write outside.
export async function makeJobSubfolder(realJobFolder: string, names: readonly string[]): Promise<{ path: string } | 'outside'> {
  let current = realJobFolder;
  for (const name of names) {
    const next = join(current, name);
    await mkdir(next, { recursive: true });
    current = await realpath(next);
    if (!current.startsWith(realJobFolder + sep)) {
      return 'outside';
    }
  }
  return { path: current };
}

// Written under a temporary name and renamed, so a reader never sees half a file.
export async function writeFileAtomically(path: string, content: string | Uint8Array): Promise<void> {
  const temporaryPath = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(temporaryPath, content);
    await rename(temporaryPath, path);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}
