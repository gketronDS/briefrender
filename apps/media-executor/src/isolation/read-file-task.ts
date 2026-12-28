// The program that runs INSIDE the container: reads one file from standard input and answers on
// standard output (see read-task-format.ts). It is the only code that opens a stranger's file.
//
// Its folder for results is a temporary one, which goes away with the container.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import type { AssetRef, Deck } from '../../../../packages/contracts/src/deck.ts';
import { decomposePptx } from '../decompose-pptx.ts';
import { DeckReadError } from '../errors.ts';
import type { SlideImagesResult } from '../slide-images.ts';
import { sniffDeckFormat } from '../sniff.ts';
import { deckAssets } from './deck-assets.ts';
import { decodeMessage, encodeMessage, ReadRequestSchema } from './read-task-format.ts';
import type { ReadAnswer } from './read-task-format.ts';

const MAX_MESSAGE_LENGTH = 2000;

export async function answerReadRequest(message: Uint8Array): Promise<Buffer> {
  const { header, body } = decodeMessage(message);
  const request = ReadRequestSchema.parse(header);
  const format = await sniffDeckFormat(body, request.filename);
  if (format !== 'pptx') {
    return refusal('unknown_format', `Only .pptx decks are supported in this step (detected: ${format ?? 'unknown'})`);
  }

  const outputDir = await mkdtemp(join(tmpdir(), 'briefrender-read-'));
  try {
    const { deck, slideImages } = await decomposePptx(body, request.filename, {
      outputDir,
      renderSlideImages: request.render_slide_images,
    });
    return await encodeDeck(deck, slideImages, outputDir);
  } catch (error) {
    if (error instanceof DeckReadError) {
      return refusal(error.code, error.message);
    }
    throw error;
  } finally {
    await rm(outputDir, { recursive: true, force: true });
  }
}

function refusal(code: string, message: string): Buffer {
  return encodeMessage({ status: 'refused', code, message: message.slice(0, MAX_MESSAGE_LENGTH) }, []);
}

async function encodeDeck(deck: Deck, slideImages: SlideImagesResult, outputDir: string): Promise<Buffer> {
  const bodies: Uint8Array[] = [Buffer.from(JSON.stringify(deck), 'utf8')];
  const files = [{ path: 'deck.json', size: bodies[0]?.length ?? 0 }];
  // The same picture can be on many slides; it is sent once.
  const paths = new Set(deckAssets(deck).map((asset: AssetRef) => asset.path).filter((path) => path !== null));
  for (const path of paths) {
    const bytes = await readFile(join(outputDir, path));
    bodies.push(bytes);
    files.push({ path, size: bytes.length });
  }
  return encodeMessage({ status: 'read', slide_images: slideImagesReport(slideImages), files }, bodies);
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
