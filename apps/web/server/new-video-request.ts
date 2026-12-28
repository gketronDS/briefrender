// Which request may make a video, and what it holds: a few words in a header and the file itself as
// the body. The words come first, so a wrong request is refused before its file is read.
import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { MAX_BRIEF_BYTES } from '../../../packages/contracts/src/brief.ts';
import { sniffDeckFormat } from '../../media-executor/src/sniff.ts';
import { findChangeProblem } from '../../script-editor/request-guard.ts';
import { kindByName, MAX_SOURCE_BYTES, megabytes, tooLargeSentence } from '../client/source-kinds.ts';
import type { SourceKind } from '../client/source-kinds.ts';
import type { VideoSource } from './make-video.ts';
import { MAX_TITLE_LENGTH, NEW_VIDEO_HEADER } from './new-video-types.ts';
import type { NewVideoWords } from './new-video-types.ts';

export interface RequestProblem {
  status: number;
  message: string;
}

const UPLOAD_TYPE = 'application/octet-stream';
const NOT_JSON = 415;

const NewVideoWordsSchema = z
  .strictObject({
    title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
    fileName: z.string().min(1).max(1_000).nullable(),
    // recogniseLink says what is wrong with one that is no link.
    link: z.string().min(1).max(3_000).nullable(),
    wholeFolder: z.boolean(),
  })
  .refine(({ fileName, link }) => fileName === null || link === null);
const LinkSchema = z.strictObject({ link: z.string() });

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
    return { status: 400, message: 'The name of the video is missing or too long. Nothing was made.' };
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

// The bytes decide, so a deck with a wrong name is still a deck. For what the bytes do not tell, the
// name does; whoever reads the file then says what is wrong with it.
async function kindOf(bytes: Uint8Array, fileName: string): Promise<SourceKind['id']> {
  // A zip is never a brief. Which kind it is shows only when it is opened, and with isolation that
  // happens in the container alone.
  if (Buffer.from(bytes.subarray(0, 2)).toString('latin1') === 'PK') {
    return 'source';
  }
  if ((await sniffDeckFormat(bytes, fileName)) !== null) {
    return 'source';
  }
  const looksLikeBrief = Buffer.from(bytes.subarray(0, 100)).toString('latin1').trimStart().startsWith('{');
  return kindByName(fileName)?.id ?? (looksLikeBrief ? 'brief' : 'source');
}

export async function readSourceFile(request: IncomingMessage, fileName: string): Promise<VideoSource | RequestProblem> {
  const bytes = await readBytes(request);
  if (!(bytes instanceof Uint8Array)) {
    return bytes;
  }
  if ((await kindOf(bytes, fileName)) === 'source') {
    return { kind: 'source', sourceName: fileName, input: { filename: fileName, bytes } };
  }
  return bytes.length > MAX_BRIEF_BYTES ? { status: 413, message: tooLargeSentence(MAX_BRIEF_BYTES) } : { kind: 'brief', sourceName: fileName, fileName, bytes };
}

// The link in a question about one. Null when the body is something else.
export function readLink(body: unknown): string | null {
  return LinkSchema.safeParse(body).data?.link ?? null;
}
