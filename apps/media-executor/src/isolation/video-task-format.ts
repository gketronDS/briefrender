// The messages between this program and the container that makes a video (see read-task-format.ts
// for their shape). The request brings the manifest and every file it names; the answer brings the
// finished video.
//
// The answer is written by a process that a hostile picture or sound may have taken over, so
// export-in-container.ts checks it before any of it is used.
import { resolve, sep } from 'node:path';
import { z } from 'zod';
import { EXPORT_FAILURE_CODES } from '../ffmpeg-tools.ts';
import type { ExportFailureCode } from '../ffmpeg-tools.ts';

const NEWLINE = 0x0a;
// A manifest of a long video is a few megabytes at most.
export const MAX_REQUEST_HEADER_BYTES = 50_000_000;

export const VideoRequestSchema = z.strictObject({
  // 'check' only says whether the video could be made; it is sent the camera files alone.
  task: z.enum(['check', 'export']),
  // Checked with parseRenderManifest.
  manifest: z.unknown(),
  size: z.strictObject({ width: z.number().int().positive(), height: z.number().int().positive() }),
  encoder: z.strictObject({ encoder: z.string(), preset: z.string(), crf: z.number(), tune: z.string(), pixelFormat: z.literal('yuv420p') }),
  // The bytes follow in this order. A path is the one the manifest uses.
  files: z.array(z.strictObject({ path: z.string(), size: z.number().int().nonnegative() })),
});
export type VideoRequest = z.input<typeof VideoRequestSchema>;

// What only this side can say. From the container, 'interrupted' would be a lie: nobody tells it to
// stop, and a caller would think that a person or a worker did.
const HOST_ONLY_CODES: readonly ExportFailureCode[] = ['interrupted', 'container_failed', 'files_too_large'];
const failureCode = z.enum(EXPORT_FAILURE_CODES).refine((code) => !HOST_ONLY_CODES.includes(code));

const word = z.string().max(100);

export const VideoAnswerSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('usable') }),
  z.strictObject({ status: z.literal('unusable'), message: z.string().max(2000) }),
  z.strictObject({
    status: z.literal('exported'),
    build: z.strictObject({ version: word, configuration: z.string().max(10_000) }),
    probe: z.strictObject({
      codec: word,
      width: z.number(),
      height: z.number(),
      pixelFormat: word,
      frameRate: word,
      frames: z.number(),
      durationSeconds: z.number(),
      colour: word,
    }),
    audioProbe: z.strictObject({ codec: word, sampleRate: z.number(), channels: z.number(), durationSeconds: z.number() }).optional(),
  }),
  z.strictObject({ status: z.literal('failed'), code: failureCode, message: z.string().max(2000) }),
]);
export type VideoAnswer = z.output<typeof VideoAnswerSchema>;

// Where a file of the job lies in a copy of its folder, or null for a path that leads out of it.
export function placeInFolder(folder: string, path: string): string | null {
  const place = resolve(folder, path);
  return place.startsWith(folder + sep) ? place : null;
}

// Reads a message piece by piece: first its header line, then the bytes of each file in turn. So a
// large camera video is never in memory as a whole.
export class MessageReader {
  private readonly pieces: AsyncIterator<Buffer>;
  // Read already, but not given out yet.
  private rest: Buffer = Buffer.alloc(0);

  constructor(stream: AsyncIterable<Buffer>) {
    this.pieces = stream[Symbol.asyncIterator]();
  }

  async header(): Promise<unknown> {
    const line: Buffer[] = [];
    let length = 0;
    for (;;) {
      const piece = await this.next();
      const end = piece.indexOf(NEWLINE);
      line.push(end === -1 ? piece : piece.subarray(0, end));
      length += piece.length;
      if (end !== -1) {
        this.rest = piece.subarray(end + 1);
        return JSON.parse(Buffer.concat(line).toString('utf8')) as unknown;
      }
      if (length > MAX_REQUEST_HEADER_BYTES) {
        throw new Error('the header of the message is too long');
      }
    }
  }

  async *bytes(size: number): AsyncGenerator<Buffer> {
    let missing = size;
    while (missing > 0) {
      const piece = await this.next();
      const wanted = piece.subarray(0, missing);
      this.rest = piece.subarray(wanted.length);
      missing -= wanted.length;
      yield wanted;
    }
  }

  private async next(): Promise<Buffer> {
    if (this.rest.length > 0) {
      const piece = this.rest;
      this.rest = Buffer.alloc(0);
      return piece;
    }
    const { value, done } = await this.pieces.next();
    if (done === true) {
      throw new Error('the message ends too early');
    }
    return value as Buffer;
  }
}
