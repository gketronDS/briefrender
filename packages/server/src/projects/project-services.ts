// What every operation on a saved project is given, and the one step that happens outside the
// database: copying files into the object store.
import type { Database } from '../db/database.ts';
import { objectKey } from '../ports.ts';
import type { Clock, IdSource, ObjectStore, Principal, StoredObject } from '../ports.ts';
import type { LocalFile } from './deck-files.ts';

export interface ProjectServices {
  database: Database;
  objects: ObjectStore;
  clock: Clock;
  ids: IdSource;
}

export function storedObject(principal: Principal, { sha256, sizeBytes, mediaType }: LocalFile): StoredObject {
  return { key: objectKey(principal.workspaceId, sha256), sha256, sizeBytes, mediaType };
}

// Call this before the transaction. If the save then fails, an unused file is left over, which
// harms nobody; the other order could leave a version whose pictures do not exist. The store
// checks the bytes against the hash, and throws an ObjectStoreError when a file cannot be kept.
// A file that is stored already is stored again on purpose: that is what repairs a damaged one,
// and `has` cannot tell that it is damaged.
export async function uploadFiles(services: ProjectServices, principal: Principal, files: readonly LocalFile[]): Promise<void> {
  for (const file of files) {
    await services.objects.putFile(storedObject(principal, file), file.sourcePath);
  }
}
