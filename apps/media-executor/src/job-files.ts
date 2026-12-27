// Reading and writing inside a job folder whose files may be hostile: a path from a file is
// resolved and must stay inside the folder, and output is renamed into place when complete.
import { randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, open, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

// A job-relative path as its real path, which must be a file inside the job folder's real
// path. realpath follows symlinks, so a link that leads elsewhere is caught; programs are then
// given the real paths checked here.
export async function resolveJobFile(realJobFolder: string, relativePath: string): Promise<{ path: string } | 'missing' | 'outside'> {
  try {
    const realFile = await realpath(resolve(realJobFolder, relativePath));
    if (!realFile.startsWith(realJobFolder + sep)) {
      return 'outside';
    }
    const isFile = (await stat(realFile)).isFile();
    return isFile ? { path: realFile } : 'missing';
  } catch {
    return 'missing';
  }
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

// True when the path itself is a symbolic link to something outside the folder, or to nothing.
async function isOutsideLink(realJobFolder: string, path: string): Promise<boolean> {
  try {
    if (!(await lstat(path)).isSymbolicLink()) {
      return false;
    }
  } catch {
    // Nothing is there yet.
    return false;
  }
  try {
    return !(await realpath(path)).startsWith(realJobFolder + sep);
  } catch {
    // Writing through a link to nothing would create a file wherever it points.
    return true;
  }
}

// The path of the first of these names (files or folders a command is about to write) that is a
// link out of the job folder, or null. The folder itself is the user's choice and may be a link.
export async function findOutsideLink(jobFolder: string, names: readonly string[]): Promise<string | null> {
  let realJobFolder: string;
  try {
    realJobFolder = await realpath(jobFolder);
  } catch {
    // No such folder yet, so there are no links in it.
    return null;
  }
  for (const name of names) {
    const path = join(jobFolder, name);
    if (await isOutsideLink(realJobFolder, path)) {
      return path;
    }
  }
  return null;
}

// The sentence for such a link. `nothing` says what was not done, such as 'written'.
export function outsideLinkRefusal(path: string, nothing: string): string {
  return `Cannot write output: ${path} is a link that leads outside the folder, or nowhere; remove that link and run again. Nothing was ${nothing}.`;
}

// Waits until the file is on the disk itself, so that a power loss cannot take it away any more.
export async function syncToDisk(path: string): Promise<void> {
  const file = await open(path, 'r');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

// The same for the names in a folder. Some file systems cannot do this for a folder; the content of
// its files is then still safe, so that is no error.
export async function syncFolderToDisk(path: string): Promise<void> {
  await syncToDisk(path).catch(() => undefined);
}

// Written under a temporary name and renamed, so a reader never sees half a file, and a link in
// the file's place is replaced, not followed. A file that is replaced keeps its permissions,
// unless the caller names the ones it must have. `toDisk` waits for the disk before the earlier
// file is replaced.
export async function writeFileAtomically(path: string, content: string | Uint8Array, options: { permissions?: number; toDisk?: boolean } = {}): Promise<void> {
  const temporaryPath = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    const permissionBits = options.permissions ?? (await permissionsOf(path));
    if (permissionBits === null) {
      await writeFile(temporaryPath, content);
    } else {
      // Readable by its owner only until it has the earlier file's permissions.
      await writeFile(temporaryPath, content, { mode: 0o600 });
      await chmod(temporaryPath, permissionBits);
    }
    if (options.toDisk === true) {
      await syncToDisk(temporaryPath);
    }
    await rename(temporaryPath, path);
  } catch (error) {
    // The user knows the file by its real name.
    if (error instanceof Error && 'path' in error && error.path === temporaryPath) {
      error.path = path;
    }
    throw error;
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

// Null when there is no file yet.
async function permissionsOf(path: string): Promise<number | null> {
  try {
    const status = await stat(path);
    return status.isFile() ? status.mode & 0o777 : null;
  } catch {
    return null;
  }
}
