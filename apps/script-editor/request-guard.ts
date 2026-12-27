// Which requests the editor answers. It runs on the user's own machine and can spend money, so a
// web page the user happens to have open must be able neither to read from it nor to change
// anything:
// - only the exact address that was printed is answered. A site that points its own name at
//   127.0.0.1 (DNS rebinding) sends that name as the Host, and is refused;
// - a change must come from this page (Origin), carry the token that only this page was given, and
//   be JSON, which a plain form of another site cannot send.
import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

export const TOKEN_HEADER = 'x-script-token';
// 60 narrations of 10,000 characters, written as JSON, fit well.
export const MAX_REQUEST_BYTES = 4_000_000;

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

export function findChangeProblem(request: IncomingMessage, host: string, token: string): GuardProblem | null {
  if (request.headers.origin !== `http://${host}`) {
    return { status: 403, message: 'This request did not come from the editor page, so nothing was done.' };
  }
  if (!isSameToken(request.headers[TOKEN_HEADER], token)) {
    return { status: 403, message: 'This page belongs to an earlier run of this program. Copy any text you typed, then reload the page.' };
  }
  const mediaType = (request.headers['content-type'] ?? '').split(';', 1)[0]?.trim().toLowerCase();
  return mediaType === 'application/json' ? null : { status: 415, message: 'The request must be JSON.' };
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
