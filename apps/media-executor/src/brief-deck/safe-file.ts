// Reads a file a user named, without trusting it: never more than a set number of bytes, and
// only an ordinary file, so a device or a pipe can neither block the command nor fill memory.
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

export type FileReading =
  | { status: 'read'; bytes: Uint8Array }
  | { status: 'failed'; reason: 'not_a_file' | 'too_large' | { errorCode: string } };

export interface SafeReadOptions {
  maxBytes: number;
  // Refuse a file whose last path part is a symbolic link (the error code is ELOOP).
  refuseSymlink?: boolean;
}

export async function readFileSafely(path: string, options: SafeReadOptions): Promise<FileReading> {
  // O_NONBLOCK: opening a named pipe must not wait for a writer.
  const symlinkFlag = options.refuseSymlink === true ? constants.O_NOFOLLOW : 0;
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | symlinkFlag);
    const info = await file.stat();
    if (!info.isFile()) {
      return { status: 'failed', reason: 'not_a_file' };
    }
    // One byte more than allowed is asked for, so a file that grew after `stat` is noticed.
    const buffer = Buffer.alloc(Math.min(info.size, options.maxBytes) + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (info.size > options.maxBytes || length > options.maxBytes) {
      return { status: 'failed', reason: 'too_large' };
    }
    return { status: 'read', bytes: new Uint8Array(buffer.subarray(0, length)) };
  } catch (error) {
    const errorCode = fileErrorCode(error);
    if (errorCode === null) throw error;
    return { status: 'failed', reason: { errorCode } };
  } finally {
    await file?.close();
  }
}

// The code of a Node file-system error, such as ENOENT, or null for any other error.
export function fileErrorCode(error: unknown): string | null {
  const hasCode = error instanceof Error && 'code' in error && typeof error.code === 'string';
  return hasCode ? (error.code as string) : null;
}

// The rest of a sentence that starts with the file's name. `limit` is the size in words.
export function readingProblem(reading: Extract<FileReading, { status: 'failed' }>, limit: string): string {
  if (reading.reason === 'too_large') return `is larger than ${limit}`;
  if (reading.reason === 'not_a_file') return 'is not an ordinary file';
  return `cannot be read (${reading.reason.errorCode})`;
}
