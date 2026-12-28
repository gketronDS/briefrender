// Which request may make a video, and what it holds: a few words in a header and the file itself as
// the body. The words come first, so a wrong request is refused before its file is read.
import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { sniffDeckFormat } from '../../media-executor/src/sniff.ts';
import { findChangeProblem } from '../../script-editor/request-guard.ts';
import { allKinds, MAX_SOURCE_BYTES, megabytes, SOURCE_KINDS, tooLargeSentence } from '../client/source-kinds.ts';
import type { SourceKind } from '../client/source-kinds.ts';
import type { VideoSource } from './make-video.ts';
import { MAX_TITLE_LENGTH, NEW_VIDEO_HEADER } from './new-video-types.ts';
import type { NewVideoWords } from './new-video-types.ts';
import { ViewerOutcomeSchema } from './video-goal.ts';

export interface RequestProblem {
  status: number;
  message: string;
}

const UPLOAD_TYPE = 'application/octet-stream';
const NOT_JSON = 415;

const NewVideoWordsSchema = z.strictObject({
  title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
  outcome: ViewerOutcomeSchema,
  fileName: z.string().min(1).max(1_000).nullable(),
});

// The editor's rules, but for a file. Its check of the content type comes last, so an answer about
// that one means that Origin and token were right. Another site cannot send this type unasked either.
export function findUploadProblem(request: IncomingMessage, host: string, token: string): RequestProblem | null {
  const problem = findChangeProblem(request, host, token);
  if (problem !== null && problem.status !== NOT_JSON) {
    return problem;
  }
  return request.headers['content-type'] === UPLOAD_TYPE ? null : { status: NOT_JSON, message: 'The file must be sent as plain bytes.' };
}

export function readWords(request: IncomingMessage): NewVideoWords | RequestProblem {
  const written = request.headers[NEW_VIDEO_HEADER];
  try {
    return NewVideoWordsSchema.parse(JSON.parse(decodeURIComponent(String(written))));
  } catch {
    return { status: 400, message: 'The name of the video or the viewer outcome is missing or too long. Nothing was made.' };
  }
}

// Reads the whole file, but never keeps more than the limit: the size a request states is only used
// to refuse it sooner. The rest of a file that is too large is read and dropped, because a browser
// reads the refusal only when it has sent everything.
async function readBytes(request: IncomingMessage): Promise<Uint8Array | RequestProblem> {
  const tooLarge = { status: 413, message: `This file is too large: a file may have up to ${megabytes(MAX_SOURCE_BYTES)}. Nothing was made.` };
  if (Number(request.headers['content-length'] ?? 0) > MAX_SOURCE_BYTES) {
    return tooLarge;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size <= MAX_SOURCE_BYTES) {
      chunks.push(chunk as Buffer);
    }
  }
  return size > MAX_SOURCE_BYTES ? tooLarge : Buffer.concat(chunks);
}

// The bytes decide, so a deck with a wrong name is still a deck. Only a brief that is no JSON at all
// is known by its name; the brief command then says what is wrong with it.
async function kindOf(bytes: Uint8Array, fileName: string): Promise<SourceKind | null> {
  const deckFormat = await sniffDeckFormat(bytes, fileName);
  const looksLikeBrief = Buffer.from(bytes.subarray(0, 100)).toString('latin1').trimStart().startsWith('{');
  const id = deckFormat ?? (looksLikeBrief || fileName.toLowerCase().endsWith('.json') ? 'brief' : null);
  return SOURCE_KINDS.find((kind) => kind.id === id) ?? null;
}

export async function readSourceFile(request: IncomingMessage, fileName: string): Promise<VideoSource | RequestProblem> {
  const bytes = await readBytes(request);
  if (!(bytes instanceof Uint8Array)) {
    return bytes;
  }
  const kind = await kindOf(bytes, fileName);
  if (kind === null) {
    return { status: 422, message: `What is in this file is not ${allKinds()}. Nothing was made.` };
  }
  return bytes.length > kind.maxBytes ? { status: 413, message: tooLargeSentence(kind) } : { kind, fileName, bytes };
}
