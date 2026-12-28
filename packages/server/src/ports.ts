// What the operations need from the outside world, passed in by whoever runs them, so tests can
// choose the time and the ids.

export interface Clock {
  now(): Date;
}

export interface IdSource {
  newId(): string;
}

// A stored file, addressed by the hash of its bytes.
export interface StoredObject {
  key: string;
  sha256: string;
  sizeBytes: number;
  mediaType: string;
}

// The key, not an address, is what the database keeps. Each workspace has its own objects:
// private files are never shared between customers, even when their bytes are equal.
export function objectKey(workspaceId: string, sha256: string): string {
  return `workspaces/${workspaceId}/objects/${sha256}`;
}

// Where big files live: a local folder now, any S3-compatible service later.
export interface ObjectStore {
  // Returns only when the bytes would survive a power cut. Storing a file again is fine.
  putFile(object: StoredObject, sourcePath: string): Promise<void>;
  // Checks the bytes on the way out, and leaves no file behind when they are wrong.
  getFile(object: StoredObject, destinationPath: string): Promise<void>;
  // Whether a file of the right size is there. It does not read the bytes, so it also says true
  // for a damaged file of that size; only getFile finds that out.
  has(object: StoredObject): Promise<boolean>;
  // Reads every byte and keeps nothing. Throws as getFile does when the file is missing or damaged.
  checkFile(object: StoredObject): Promise<void>;
}

export type ObjectStoreErrorCode = 'content_mismatch' | 'object_missing' | 'object_damaged' | 'storage_failed';

export class ObjectStoreError extends Error {
  readonly code: ObjectStoreErrorCode;

  constructor(code: ObjectStoreErrorCode, message: string) {
    super(message);
    this.name = 'ObjectStoreError';
    this.code = code;
  }
}

// Who asks for an operation. Until people can sign in there is one: the local user, in the
// workspace that the first migration creates.
export interface Principal {
  workspaceId: string;
  actor: string;
}

export const LOCAL_PRINCIPAL: Principal = { workspaceId: '00000000-0000-4000-8000-000000000001', actor: 'local' };
