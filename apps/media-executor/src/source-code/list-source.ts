// Lists what could be picked from a source folder, without opening any file in it.
import { lstat, opendir } from 'node:fs/promises';
import { join } from 'node:path';
import { isPlainRelativePath } from '../../../../packages/contracts/src/brief.ts';
import { reasonToLeaveOut } from './left-out.ts';
import type { LeftOutReason } from './left-out.ts';

export interface SourceListing {
  files: { path: string; bytes: number }[];
  // A folder that is left out is one entry; what is inside it is not looked at.
  leftOut: { path: string; reason: LeftOutReason }[];
  // True when the folder holds more than the limit, so the lists are not complete.
  isCutShort: boolean;
}

// Files, folders and links together.
export const MAX_LISTED = 5_000;

export async function listSourceFolder(folder: string, excludedPaths: readonly string[], maxListed = MAX_LISTED): Promise<SourceListing> {
  const listing: SourceListing = { files: [], leftOut: [], isCutShort: false };
  const waitingFolders = [''];
  let seenCount = 0;
  for (let parent = waitingFolders.shift(); parent !== undefined; parent = waitingFolders.shift()) {
    for await (const entry of await opendir(join(folder, parent))) {
      seenCount += 1;
      if (seenCount > maxListed) {
        return sorted({ ...listing, isCutShort: true });
      }
      const path = parent === '' ? entry.name : `${parent}/${entry.name}`;
      const reason = entry.isSymbolicLink() ? 'a symbolic link' : reasonToLeaveOut(path, excludedPaths);
      if (reason !== null) {
        listing.leftOut.push({ path, reason });
      } else if (!isPlainRelativePath(path)) {
        listing.leftOut.push({ path, reason: 'name cannot be used' });
      } else if (entry.isDirectory()) {
        waitingFolders.push(path);
      } else if (entry.isFile()) {
        listing.files.push({ path, bytes: (await lstat(join(folder, path))).size });
      } else {
        listing.leftOut.push({ path, reason: 'not an ordinary file' });
      }
    }
  }
  return sorted(listing);
}

// Folders are read in the disk's own order, which differs from one computer to the next.
function sorted(listing: SourceListing): SourceListing {
  const byPath = (first: { path: string }, second: { path: string }): number => (first.path < second.path ? -1 : 1);
  return { ...listing, files: listing.files.sort(byPath), leftOut: listing.leftOut.sort(byPath) };
}
