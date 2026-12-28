// Which requests the editor answers. It runs on the user's own machine and can spend money, so a
// web page the user happens to have open must be able neither to read from it nor to change
// anything:
// - only the exact address that was printed is answered. A site that points its own name at
//   127.0.0.1 (DNS rebinding) sends that name as the Host, and is refused;
// - a change must come from this page (Origin), carry the token that only this page was given, and
//   be JSON, or a recording for the one address that takes those. A plain form of another site
//   can send neither.
import { timingSafeEqual } from 'node:crypto';
import { open } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';

export const TOKEN_HEADER = 'x-script-token';
// 60 narrations of 10,000 characters, written as JSON, fit well.
export const MAX_REQUEST_BYTES = 4_000_000;

// How long a recording's upload may stand still, and how long all of it may take. It comes from this
// same computer, so both are long; without them a browser that was put to sleep, or one that sends
// a little now and then, would keep the editor busy.
interface UploadLimits {
  pauseMs: number;
  totalMs: number;
}
const UPLOAD_LIMITS: UploadLimits = { pauseMs: 20_000, totalMs: 120_000 };

export const JSON_TYPES: readonly string[] = ['application/json'];
// What browsers record, without and with a camera.
export const RECORDING_TYPES: readonly string[] = ['audio/webm', 'audio/mp4', 'audio/ogg', 'video/webm', 'video/mp4'];

export interface GuardProblem {
  status: 400 | 403 | 413 | 415;
  message: string;
}

export function findHostProblem(request: IncomingMessage, host: string): GuardProblem | null {
  return request.headers.host === host ? null : { status: 403, message: `Open the editor at http://${host}/ and at no other address.` };
}

function isSameToken(sent: string | string[] | undefined, token: string): boolean {
  const sentBytes = Buffer.from(typeof sent === 'string' ? sent : '');
  const tokenBytes = Buffer.from(token);
  return sentBytes.length === tokenBytes.length && timingSafeEqual(sentBytes, tokenBytes);
}

// The media type without its parameters, such as '; codecs=opus'.
export function mediaTypeOf(request: IncomingMessage): string {
  return (request.headers['content-type'] ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? '';
}

export function findChangeProblem(request: IncomingMessage, host: string, token: string, allowedTypes = JSON_TYPES): GuardProblem | null {
  // https is for a server that is reached through a public address. The host is exact either way.
  if (request.headers.origin !== `http://${host}` && request.headers.origin !== `https://${host}`) {
    return { status: 403, message: 'This request did not come from the editor page, so nothing was done.' };
  }
  if (!isSameToken(request.headers[TOKEN_HEADER], token)) {
    return { status: 403, message: 'This page belongs to an earlier run of this program. Copy any text you typed, then reload the page.' };
  }
  if (allowedTypes.includes(mediaTypeOf(request))) {
    return null;
  }
  const message = allowedTypes === JSON_TYPES ? 'The request must be JSON.' : 'A recording must be webm, mp4 or ogg audio, or webm or mp4 video.';
  return { status: 415, message };
}

// Reads the whole body, but never more than the limit. The size a request states is not trusted.
export async function readJsonBody(request: IncomingMessage): Promise<{ value: unknown } | GuardProblem> {
  const chunks: Buffer[] = [];
  let size = 0;
  // Not destroyed on an early return: the refusal still has to go out on the same connection.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += (chunk as Buffer).length;
    if (size > MAX_REQUEST_BYTES) {
      return { status: 413, message: `The request is larger than ${MAX_REQUEST_BYTES / 1_000_000} MB, so nothing was done.` };
    }
    chunks.push(chunk as Buffer);
  }
  try {
    return { value: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    return { status: 400, message: 'The request is not valid JSON.' };
  }
}

// Writes the body to a new file piece by piece, so a large one is never held in memory. Gives its
// size. Throws when the body breaks off, takes too long, or is ended by `signal`; the caller removes
// the file.
export async function saveBody(request: IncomingMessage, path: string, maxBytes: number, options: { signal?: AbortSignal; limits?: UploadLimits } = {}): Promise<{ size: number } | GuardProblem> {
  const { signal, limits = UPLOAD_LIMITS } = options;
  const file = await open(path, 'wx');
  // A recording that has arrived whole is still saved.
  const cutOff = (): void => {
    if (!request.complete) {
      request.destroy();
    }
  };
  request.setTimeout(limits.pauseMs, cutOff);
  const totalTimer = setTimeout(cutOff, limits.totalMs);
  signal?.addEventListener('abort', cutOff);
  if (signal?.aborted === true) {
    cutOff();
  }
  let size = 0;
  try {
    // Not destroyed on an early end, as in readJsonBody.
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      size += (chunk as Buffer).length;
      if (size > maxBytes) {
        break;
      }
      await file.writeFile(chunk as Buffer);
    }
    if (size > maxBytes) {
      // The rest is read and dropped: a browser sends all of it before it looks at the answer.
      request.resume();
      return { status: 413, message: `The recording is larger than ${maxBytes / 1_000_000} MB, so nothing was saved.` };
    }
    return { size };
  } finally {
    // The answer may take longer than that to work out.
    request.setTimeout(0);
    clearTimeout(totalTimer);
    signal?.removeEventListener('abort', cutOff);
    await file.close();
  }
}
