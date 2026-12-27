// A place that keeps trace files until the collector fetches them: a plain folder
// (folder-store.ts) or S3-style storage (s3-store.ts). The run that is traced puts files in;
// the collector lists and reads them. Nothing here deletes a file: the storage's own expiry
// rule does that.
import { randomUUID } from 'node:crypto';

// One batch of a run holds a few hundred kilobytes at most, or some megabytes when the
// prompts are recorded too. The writing side keeps to the same limit.
export const MAX_TRACE_FILE_BYTES = 32 * 1024 * 1024;

export type TraceFileContent =
  | { kind: 'bytes'; bytes: Uint8Array }
  | { kind: 'too-large' }
  // A link, a folder or a device in a file's place.
  | { kind: 'not-a-file' }
  // It expired between the listing and the reading.
  | { kind: 'missing' };

export interface TraceStore {
  // Where the files are, for messages. It also tells two stores apart, so it never changes
  // while the same place is meant.
  readonly address: string;
  // Throws a TraceStoreError of kind 'setup' if this place can never take files. It writes
  // nothing and connects to nothing, so it says nothing about a sign-in or the network.
  checkSetup(): Promise<void>;
  put(name: string, bytes: Uint8Array): Promise<void>;
  // Every name in the place, whatever it looks like and in no particular order. It fails
  // rather than leave some out.
  list(): Promise<string[]>;
  // Reads one more byte than the limit at most, whatever size the store claims.
  get(name: string, maxBytes: number): Promise<TraceFileContent>;
}

// signed-out: the storage needs a sign-in, which is missing or has expired. Normal, and it
// passes. unavailable: anything else that may pass. setup: the settings cannot work.
export type TraceStoreErrorKind = 'signed-out' | 'unavailable' | 'setup';

// The message is one plain sentence. It never quotes the storage's answer or a key.
export class TraceStoreError extends Error {
  readonly kind: TraceStoreErrorKind;

  constructor(kind: TraceStoreErrorKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

const TRACE_FILE_NAME = /^\d{8}T\d{9}Z-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/;

// Only such names are ever read, written or remembered, so no name can lead out of the store.
export function isTraceFileName(name: string): boolean {
  return TRACE_FILE_NAME.test(name);
}

// 20260102T030405678Z-<random id>.json: names sort by the UTC time of saving, and two runs that
// save in the same millisecond do not collide.
export function newTraceFileName(savedAt: Date): string {
  const time = savedAt.toISOString().replaceAll(/[-:.]/g, '');
  return `${time}-${randomUUID()}.json`;
}

export function requireTraceFileName(name: string): void {
  if (!isTraceFileName(name)) {
    throw new Error('Not the name of a trace file.');
  }
}

// The bytes of a stream, or 'too-large' as soon as there are more than `maxBytes`. Leaving the
// loop early also closes the stream.
export async function readAtMost(stream: AsyncIterable<Uint8Array>, maxBytes: number): Promise<Uint8Array | 'too-large'> {
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  for await (const chunk of stream) {
    totalBytes += chunk.byteLength;
    if (totalBytes > maxBytes) {
      return 'too-large';
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
