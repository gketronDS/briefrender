// Reads a file that may come from a stranger: the file is opened only inside a throwaway
// container (container-run.ts), and the answer is checked (checked-read-result.ts) before
// anything is written. When the container cannot run, the read fails; the file is never opened
// here instead. Anything that takes uploads must use these functions, and not decomposeFile or
// readDocument.
import type { Deck } from '../../../../packages/contracts/src/deck.ts';
import type { SourceMaterial } from '../../../../packages/contracts/src/source-material.ts';
import type { DecomposeResult } from '../decompose-pptx.ts';
import type { DocumentFormat } from '../document/read-document.ts';
import { sha256Hex, storeAsset } from '../pptx/assets.ts';
import type { SlideImagesResult, SlideImagesUnavailableReason } from '../slide-images.ts';
import type { DeckFormat } from '../sniff.ts';
import { checkInWorker } from './check-in-worker.ts';
import type { CheckedAnswer, OriginalFile, SlideImagesReport } from './checked-read-result.ts';
import { runInContainer } from './container-run.ts';
import type { ContainerRun } from './container-run.ts';
import { encodeMessage } from './read-task-format.ts';
import type { ReadRequest } from './read-task-format.ts';

// Built from infra/app-image/Dockerfile. It must be on this computer already.
export const DEFAULT_READER_IMAGE = 'briefrender-app:local';

const MEGABYTE = 1_000_000;
export const MAX_UNTRUSTED_FILE_BYTES = 200 * MEGABYTE;
const MAX_ANSWER_BYTES = 600 * MEGABYTE;
// Long enough for a large deck: LibreOffice and pdftoppm alone may take two minutes each.
const READ_TIMEOUT_MS = 600_000;
// The path of read-file-task.ts in the image, whose code is in /app.
const READ_COMMAND = ['node', '/app/apps/media-executor/src/isolation/read-file-task.ts'];

const INTERRUPTED = 'reading the file was interrupted';

// Which container opens the files. Left out, each has its usual value.
export interface Isolation {
  image?: string | undefined;
  // The Docker program: a name looked up on PATH, or a path.
  docker?: string | undefined;
}

export interface ReadUntrustedFileOptions extends Isolation {
  outputDir: string;
  // Default true.
  renderSlideImages?: boolean;
  timeoutMs?: number;
  // Aborting this stops the reading, for example on Ctrl-C.
  signal?: AbortSignal | undefined;
}

// `format` is what the reader took the file for.
type DeckRead = { status: 'read'; format: DeckFormat } & DecomposeResult;
// The file is at fault. The message can quote the file, so it is not safe to print as it is.
type ReadRefusal = { status: 'refused'; code: string; message: string; format: DeckFormat | DocumentFormat | null };
// The reading itself did not work. Same warning about the message.
type ReadFailure = { status: 'failed'; code: ReadFailureCode; message: string };

export type UntrustedReadResult = DeckRead | ReadRefusal | ReadFailure;
export type UntrustedSourceResult = UntrustedReadResult | { status: 'document'; material: SourceMaterial };

export type ReadFailureCode = 'file_too_large' | 'docker_missing' | 'timed_out' | 'interrupted' | 'answer_too_large' | 'container_failed' | 'answer_invalid';

// Reads a deck, a PDF or a notebook. Its pictures are written into the output folder.
export async function readUntrustedFile(bytes: Uint8Array, filename: string, options: ReadUntrustedFileOptions): Promise<UntrustedReadResult> {
  const answer = await readInContainer(bytes, { sha256: sha256Hex(bytes), filename }, '', options);
  if (answer.status === 'document') {
    // checked-read-result.ts lets none through that was not asked for.
    throw new Error('a document was read although only a deck was wanted');
  }
  return answer.status === 'read' ? keepDeck(answer, options) : answer;
}

export interface UntrustedSource {
  filename: string;
  // What a site said that the file is, or ''.
  contentType: string;
  url?: string | undefined;
  readAt: string;
}

// The same, and also reads documents: Word files, web pages and texts.
export async function readUntrustedSource(bytes: Uint8Array, source: UntrustedSource, options: ReadUntrustedFileOptions): Promise<UntrustedSourceResult> {
  const { filename, contentType, url, readAt } = source;
  const original = { sha256: sha256Hex(bytes), filename, document: { url, readAt } };
  const answer = await readInContainer(bytes, original, contentType, options);
  return answer.status === 'read' ? keepDeck(answer, options) : answer;
}

async function readInContainer(
  bytes: Uint8Array,
  original: OriginalFile & { document?: { url: string | undefined; readAt: string } },
  contentType: string,
  options: ReadUntrustedFileOptions,
): Promise<CheckedAnswer | ReadFailure> {
  if (bytes.length > MAX_UNTRUSTED_FILE_BYTES) {
    return failed('file_too_large', `the file is larger than ${MAX_UNTRUSTED_FILE_BYTES / MEGABYTE} MB`);
  }
  const { document } = original;
  const request: ReadRequest = {
    filename: original.filename,
    render_slide_images: options.renderSlideImages ?? true,
    document: document === undefined ? null : { content_type: contentType, read_at: document.readAt, ...(document.url === undefined ? {} : { url: document.url }) },
  };
  const run = await runInContainer({
    docker: options.docker ?? 'docker',
    image: options.image || DEFAULT_READER_IMAGE,
    command: READ_COMMAND,
    input: encodeMessage(request, [bytes]),
    timeoutMs: options.timeoutMs ?? READ_TIMEOUT_MS,
    maxOutputBytes: MAX_ANSWER_BYTES,
    signal: options.signal,
  });
  if (run.outcome !== 'finished') {
    return containerFailure(run);
  }

  const answer = await checkInWorker(run.output, original, options.signal);
  if (answer.status === 'invalid') {
    return failed('answer_invalid', 'the container gave an answer that failed its checks');
  }
  if (answer.status === 'interrupted') {
    return failed('interrupted', INTERRUPTED);
  }
  return answer;
}

// Only now is anything written, under names worked out here from the bytes.
async function keepDeck(answer: Extract<CheckedAnswer, { status: 'read' }>, options: ReadUntrustedFileOptions): Promise<DeckRead> {
  for (const picture of answer.pictures) {
    await storeAsset(options.outputDir, picture.bytes, picture.mediaType);
  }
  return { status: 'read', format: answer.format, deck: answer.deck, slideImages: slideImagesResult(answer.deck, answer.slideImages) };
}

// The same shape decomposeFile gives, so a caller treats both alike.
function slideImagesResult(deck: Deck, report: SlideImagesReport): SlideImagesResult {
  switch (report.status) {
    case 'rendered':
      return { ...report, images: deck.units.map((unit) => unit.background).filter((image) => image !== null) };
    case 'skipped':
      return report;
    case 'unavailable':
      // A code the container wrote. It is only shown, never decided on.
      return { ...report, reason: report.reason as SlideImagesUnavailableReason };
  }
}

function failed(code: ReadFailureCode, message: string): ReadFailure {
  return { status: 'failed', code, message };
}

function containerFailure(run: Exclude<ContainerRun, { outcome: 'finished' }>): ReadFailure {
  switch (run.outcome) {
    case 'docker_missing':
      return failed('docker_missing', 'Docker was not found, and this file is only opened inside a container');
    case 'timed_out':
      return failed('timed_out', 'reading the file took too long and was stopped');
    case 'interrupted':
      return failed('interrupted', INTERRUPTED);
    case 'output_too_large':
      return failed('answer_too_large', 'the file unpacks to more than is allowed');
    case 'failed':
      return failed('container_failed', `the container stopped (exit code ${run.exitCode ?? 'none'}): ${run.stderr.trim()}`);
  }
}
