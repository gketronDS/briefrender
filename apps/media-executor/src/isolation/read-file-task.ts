// The program that runs INSIDE the container: reads one file from standard input and answers on
// standard output (see read-task-format.ts). It is the only code that opens a stranger's file.
//
// Its folder for results is a temporary one, which goes away with the container.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import type { AssetRef, Deck } from '../../../../packages/contracts/src/deck.ts';
import { decomposeFile } from '../decompose-file.ts';
import { documentFormat, readDocument } from '../document/read-document.ts';
import type { DocumentFormat } from '../document/read-document.ts';
import { DeckReadError } from '../errors.ts';
import type { SlideImagesResult } from '../slide-images.ts';
import { sniffDeckFormat } from '../sniff.ts';
import type { DeckFormat } from '../sniff.ts';
import { deckAssets } from './deck-assets.ts';
import { decodeMessage, encodeMessage, ReadRequestSchema } from './read-task-format.ts';
import type { ReadAnswer, ReadRequest } from './read-task-format.ts';

const MAX_MESSAGE_LENGTH = 2000;

export async function answerReadRequest(message: Uint8Array): Promise<Buffer> {
  const { header, body } = decodeMessage(message);
  const request = ReadRequestSchema.parse(header);

  const deckFormat = await sniffDeckFormat(body, request.filename);
  if (deckFormat === null && request.document !== null) {
    return answerWithDocument(body, request.filename, request.document);
  }
  return answerWithDeck(body, request, deckFormat);
}

async function answerWithDocument(bytes: Uint8Array, filename: string, from: NonNullable<ReadRequest['document']>): Promise<Buffer> {
  const format = await documentFormat(bytes, filename, from.content_type);
  if (format === null) {
    return refusal(new DeckReadError('unknown_format', 'it is no kind of file that can be read'), null);
  }
  const origin = { filename, readAt: from.read_at, ...(from.url === undefined ? {} : { url: from.url }) };
  try {
    const material = await readDocument(bytes, format, origin, from.content_type);
    return encodeMessage({ status: 'document' }, [Buffer.from(JSON.stringify(material), 'utf8')]);
  } catch (error) {
    return refusal(error, format);
  }
}

// `format` is null for a file of another kind, which decomposeFile refuses.
async function answerWithDeck(bytes: Uint8Array, request: ReadRequest, format: DeckFormat | null): Promise<Buffer> {
  const outputDir = await mkdtemp(join(tmpdir(), 'briefrender-read-'));
  try {
    const { deck, slideImages } = await decomposeFile(bytes, request.filename, {
      outputDir,
      renderSlideImages: request.render_slide_images,
    });
    // decomposeFile has refused a file without a format.
    return await encodeDeck(deck, format as DeckFormat, slideImages, outputDir);
  } catch (error) {
    return refusal(error, format);
  } finally {
    await rm(outputDir, { recursive: true, force: true });
  }
}

// Any other error is a fault of ours: it ends the program, and the caller sees the exit code.
function refusal(error: unknown, format: DeckFormat | DocumentFormat | null): Buffer {
  if (!(error instanceof DeckReadError)) {
    throw error;
  }
  return encodeMessage({ status: 'refused', code: error.code, message: error.message.slice(0, MAX_MESSAGE_LENGTH), format }, []);
}

async function encodeDeck(deck: Deck, format: DeckFormat, slideImages: SlideImagesResult, outputDir: string): Promise<Buffer> {
  const bodies: Uint8Array[] = [Buffer.from(JSON.stringify(deck), 'utf8')];
  const files = [{ path: 'deck.json', size: bodies[0]?.length ?? 0 }];
  // The same picture can be on many slides; it is sent once.
  const paths = new Set(deckAssets(deck).map((asset: AssetRef) => asset.path).filter((path) => path !== null));
  for (const path of paths) {
    const bytes = await readFile(join(outputDir, path));
    bodies.push(bytes);
    files.push({ path, size: bytes.length });
  }
  return encodeMessage({ status: 'read', format, slide_images: slideImagesReport(slideImages), files }, bodies);
}

function slideImagesReport(slideImages: SlideImagesResult): Extract<ReadAnswer, { status: 'read' }>['slide_images'] {
  switch (slideImages.status) {
    case 'rendered':
      return { status: 'rendered', widthPx: slideImages.widthPx, heightPx: slideImages.heightPx };
    case 'skipped':
      return { status: 'skipped' };
    case 'unavailable':
      return { status: 'unavailable', reason: slideImages.reason, detail: slideImages.detail.slice(0, MAX_MESSAGE_LENGTH) };
  }
}

if (import.meta.main) {
  const answer = await answerReadRequest(await buffer(process.stdin));
  process.stdout.write(answer);
}
