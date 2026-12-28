// What every operation on a saved project is given, and the one step that happens outside the
// database: copying files into the object store.
import { LONG_TEXT, quoted } from '../../../contracts/src/printable-text.ts';
import type { Database } from '../db/database.ts';
import type { MutationOutcome } from '../db/run-mutation.ts';
import { ObjectStoreError, objectKey } from '../ports.ts';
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
    await putNamedFile(services.objects, storedObject(principal, file), file, 'could not be stored');
  }
}

// `storedAgain` names files that were kept before and had gone missing from the store. It tells
// about this attempt, so no receipt holds it.
export type WithStoredAgain<Value> = Value & { storedAgain: string[] };

export function withStoredAgain<Value>(outcome: MutationOutcome<Value>, storedAgain: string[]): MutationOutcome<WithStoredAgain<Value>> {
  return outcome.status === 'committed' ? { ...outcome, value: { ...outcome.value, storedAgain } } : outcome;
}

// Copies the files that are missing from the store into it, and gives their paths. Throws an
// ObjectStoreError when one cannot be stored. The caller has checked their hashes.
export async function storeMissingFiles(services: ProjectServices, principal: Principal, files: readonly LocalFile[]): Promise<string[]> {
  const missingPaths: string[] = [];
  for (const file of files) {
    const object = storedObject(principal, file);
    if (!(await services.objects.has(object))) {
      await putNamedFile(services.objects, object, file, 'is missing from the objects folder and could not be stored again');
      missingPaths.push(file.path);
    }
  }
  return missingPaths;
}

// Names the file: the store knows only the hash, and one bad file among many stops all of them.
async function putNamedFile(objects: ObjectStore, object: StoredObject, { path, sourcePath }: LocalFile, problem: string): Promise<void> {
  try {
    await objects.putFile(object, sourcePath);
  } catch (error) {
    if (!(error instanceof ObjectStoreError)) throw error;
    throw new ObjectStoreError(error.code, `The file ${quoted(path, LONG_TEXT)} ${problem}: ${error.message}`);
  }
}
