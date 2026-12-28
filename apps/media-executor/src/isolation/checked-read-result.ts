// Checks what the reading container answered. A hostile file may have taken that container
// over, so its answer is treated like an upload: it can describe a wrong deck, but it cannot
// choose where a file is written, stand in for another file, or point outside its own pictures.
// No picture is decoded here; only hashes, names and first bytes are compared.
import { isDeepStrictEqual } from 'node:util';
import { DeckSchema, parseDeck, skippedShapes } from '../../../../packages/contracts/src/deck.ts';
import type { AssetRef, Deck } from '../../../../packages/contracts/src/deck.ts';
import { sourceGaps } from '../../../../packages/contracts/src/source-gaps.ts';
import { readSourceMaterial } from '../../../../packages/contracts/src/source-material.ts';
import type { SourceMaterial } from '../../../../packages/contracts/src/source-material.ts';
import { isNestedTooDeeply } from '../../../../packages/server/src/projects/json-nesting.ts';
import { DEFAULT_BRAND } from '../brief-deck/brand.ts';
import { documentPlace } from '../document/blocks.ts';
import type { DocumentOrigin } from '../document/blocks.ts';
import { assetRefFor, sniffMediaType } from '../pptx/assets.ts';
import { deckAssets } from './deck-assets.ts';
import { decodeMessage, ReadAnswerSchema } from './read-task-format.ts';
import type { ReadAnswer } from './read-task-format.ts';

// Our own look, as it is stored in a deck.
export const OWN_DECK_BRAND = {
  name: DEFAULT_BRAND.name,
  colors: DEFAULT_BRAND.colors,
  font_family: DEFAULT_BRAND.fontFamily,
  logo: null,
};

const DECK_FILE = 'deck.json';
// A deck full of large charts is some tens of megabytes.
const MAX_DECK_BYTES = 50_000_000;
// Lists and objects in a deck. Each takes far more memory than the three bytes `{},` it can be
// written in, also in the process that gets the checked deck.
const MAX_DECK_CONTAINERS = 1_000_000;

type DeckAnswer = Extract<ReadAnswer, { status: 'read' }>;
export type SlideImagesReport = DeckAnswer['slide_images'];

export interface CheckedPicture {
  bytes: Uint8Array;
  mediaType: string;
}

// The file that was sent into the container, as this side knows it.
export interface OriginalFile {
  sha256: string;
  filename: string;
  // Only when a document was allowed too; see ReadRequestSchema.
  document?: Pick<DocumentOrigin, 'url' | 'readAt'>;
}

export type CheckedAnswer =
  | { status: 'read'; format: DeckAnswer['format']; deck: Deck; pictures: CheckedPicture[]; slideImages: SlideImagesReport }
  | { status: 'document'; material: SourceMaterial }
  | Extract<ReadAnswer, { status: 'refused' }>;

// Throws an Error with a plain reason for an answer that fails any check. A hostile answer can
// make this use far more memory than its own size, so call it through check-in-worker.ts.
export function checkReadAnswer(answer: Uint8Array, original: OriginalFile): CheckedAnswer {
  const { header: uncheckedHeader, body } = decodeMessage(answer);
  const header = ReadAnswerSchema.parse(uncheckedHeader);
  if (header.status === 'refused') {
    return header;
  }
  if (header.status === 'document') {
    return { status: 'document', material: readMaterialOf(body, original) };
  }
  const files = splitFiles(header.files, body);
  const deckBytes = files.get(DECK_FILE);
  if (deckBytes === undefined) {
    throw new Error('the answer has no deck.json');
  }
  files.delete(DECK_FILE);
  const deck = readDeck(deckBytes);
  checkIsDeckOf(deck, original, header.format);
  const pictures = checkPictures(deck, files);
  if (header.slide_images.status === 'rendered' && deck.units.some((unit) => unit.background === null)) {
    throw new Error('a slide has no picture although all were reported as made');
  }
  return { status: 'read', format: header.format, deck, pictures, slideImages: header.slide_images };
}

// Besides the deck's own rules, this makes sure that the steps after this one can use the deck:
// list the shapes and parts that were left out, and write it to deck.json.
function readDeck(deckBytes: Uint8Array): Deck {
  if (deckBytes.length > MAX_DECK_BYTES) {
    throw new Error('deck.json is too large');
  }
  const json: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(deckBytes));
  if (isNestedTooDeeply(json)) {
    throw new Error('deck.json is nested too deeply');
  }
  if (hasTooManyContainers(json)) {
    throw new Error('deck.json holds too many lists and objects');
  }
  if (typeof json === 'object' && json !== null && 'brand' in json) {
    checkDrawnDeck(json);
  }
  const deck = parseDeck(json);
  skippedShapes(deck);
  sourceGaps(deck);
  // The text that decompose writes. Throws when it would be longer than a string can be.
  void (JSON.stringify(deck, null, 2) + '\n');
  return deck;
}

// What a document says cannot be checked, but where it says it comes from can: every address and
// name in it is one that is known here, so no link in it leads a person anywhere else.
function readMaterialOf(body: Uint8Array, original: OriginalFile): SourceMaterial {
  if (original.document === undefined) {
    throw new Error('a document was not asked for');
  }
  const reading = readSourceMaterial(body);
  if (reading.status === 'refused') {
    throw new Error(reading.reason);
  }
  const { material } = reading;
  const { sha256, filename, document } = original;
  const place = documentPlace({ filename, ...document });
  const expectedOrigin = { filename: place.filename, sha256, ...(place.url === undefined ? {} : { url: place.url }), read_at: document.readAt };
  const isDocument = material.kind === 'document' || material.kind === 'web_page';
  if (!isDocument || material.id !== `src_${sha256.slice(0, 16)}` || !isDeepStrictEqual(material.origin, expectedOrigin) || material.licence !== undefined) {
    throw new Error('the document does not belong to the file that was sent');
  }
  for (const { url, source } of material.passages) {
    const isOfPage = url === undefined ? place.url === undefined : place.url !== undefined && (url === place.url || url.startsWith(`${place.url}#`));
    if (!isOfPage || source.kind !== 'document' || source.name !== material.title) {
      throw new Error('a passage names another place than the file that was sent');
    }
  }
  return material;
}

function hasTooManyContainers(json: unknown): boolean {
  const waiting: unknown[] = [json];
  let containerCount = 0;
  while (waiting.length > 0) {
    const value = waiting.pop();
    if (typeof value !== 'object' || value === null) {
      continue;
    }
    containerCount += 1;
    if (containerCount > MAX_DECK_CONTAINERS) {
      return true;
    }
    for (const inner of Object.values(value)) {
      if (typeof inner === 'object' && inner !== null) {
        waiting.push(inner);
      }
    }
  }
  return false;
}

// A deck whose slides are drawn here, such as a notebook's, has a brand. Readers only ever give it
// our own. For such a deck parseDeck joins the texts of each slide, so a small deck that shows one
// long text thousands of times would fill the memory; each element may therefore be shown once.
function checkDrawnDeck(json: object): void {
  const deck = DeckSchema.parse(json);
  if (!isDeepStrictEqual(deck.brand, OWN_DECK_BRAND)) {
    throw new Error('the deck has a brand that is not ours');
  }
  const shownIds = deck.units.flatMap((unit) => unit.element_ids);
  if (new Set(shownIds).size !== shownIds.length) {
    throw new Error('an element is shown more than once');
  }
}

function splitFiles(listed: { path: string; size: number }[], body: Uint8Array): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  let position = 0;
  for (const { path, size } of listed) {
    if (files.has(path)) {
      throw new Error('a file is listed twice');
    }
    files.set(path, body.subarray(position, position + size));
    position += size;
  }
  // Also catches a last file that is cut short.
  if (position !== body.length) {
    throw new Error('the files do not add up to the bytes received');
  }
  return files;
}

// All that a reader writes about where a deck comes from. Later steps believe more than this: the
// editor turns an address in `facts` into a link, and `viewer` is told to the narration's writer.
const READER_SOURCE_KEYS: ReadonlySet<string> = new Set(['format', 'filename', 'sha256', 'gaps', 'skipped_shapes']);

// The id and source of a deck come from the file's own hash and name, which are known here.
function checkIsDeckOf(deck: Deck, original: OriginalFile, format: DeckAnswer['format']): void {
  const { sha256 } = original;
  const isSameFile = deck.source.sha256 === sha256 && deck.source.filename === original.filename;
  if (Object.keys(deck.source).some((key) => !READER_SOURCE_KEYS.has(key))) {
    throw new Error('the deck says more about its source than a reader does');
  }
  // Only a brief has facts to cite.
  if (Object.values(deck.elements).some((element) => (element.fact_ids ?? []).length > 0)) {
    throw new Error('an element cites facts, which no file has');
  }
  if (!isSameFile || deck.source.format !== format || deck.id !== `deck_${sha256.slice(0, 16)}`) {
    throw new Error('the deck does not belong to the file that was sent');
  }
}

// Each picture must be named by the hash of its own bytes, and the deck and the files must name
// exactly the same pictures. The name to write is worked out again from the bytes and the type.
function checkPictures(deck: Deck, files: ReadonlyMap<string, Uint8Array>): CheckedPicture[] {
  const pictures = new Map<string, CheckedPicture>();
  for (const asset of deckAssets(deck)) {
    const bytes = asset.path === null ? undefined : files.get(asset.path);
    if (asset.path === null || bytes === undefined) {
      throw new Error('the deck names a picture that was not sent');
    }
    if (asset.media_type !== sniffMediaType(bytes)) {
      throw new Error('a picture is not of the type it claims');
    }
    if (!pictures.has(asset.path)) {
      pictures.set(asset.path, { bytes, mediaType: asset.media_type });
    }
    if (!isSameAsset(asset, assetRefFor(bytes, asset.media_type))) {
      throw new Error('a picture does not match its name');
    }
  }
  if (pictures.size !== files.size) {
    throw new Error('a file was sent that the deck does not name');
  }
  return [...pictures.values()];
}

function isSameAsset(claimed: AssetRef, expected: AssetRef): boolean {
  return claimed.path === expected.path && claimed.sha256 === expected.sha256 && claimed.url === expected.url;
}
