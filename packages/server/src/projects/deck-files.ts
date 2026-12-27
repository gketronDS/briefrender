// The files a deck refers to, and the check that the folder really holds them. The deck may
// come from a stranger, so nothing it says about a file is believed without looking.
import type { Deck } from '../../../contracts/src/deck.ts';
import { LONG_TEXT, quoted } from '../../../contracts/src/printable-text.ts';
import { isSafeRelativePath } from '../../../contracts/src/safe-path.ts';
import type { ProjectRefusal, ProjectRefusalCode } from './refusals.ts';

// A file that was found in the job folder.
export interface LocalFile {
  // Relative to the job folder, as the document writes it.
  path: string;
  // Where to read it from.
  sourcePath: string;
  sha256: string;
  sizeBytes: number;
  // Recognised from the file's first bytes, never copied from the deck.
  mediaType: string;
}

export interface FileReference {
  path: string;
  sha256: string;
  mediaType: string;
}

// The type is stored for good, and a later web server will repeat it. With `text/html` in this
// list, a file in a deck could run as a page. `application/octet-stream` is what `decompose`
// writes for a picture it cannot name; a browser downloads it and does not run it.
const ALLOWED_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/bmp', 'image/webp', 'application/octet-stream'];
const SHA256 = /^[0-9a-f]{64}$/;
// Half of a character pair, which UTF-8 cannot hold. The database would keep another character
// in its place, so the stored path would no longer be the one the deck names.
export const HALF_CHARACTER = /\p{Cs}/u;
// The path is part of a primary key, and PostgreSQL's index takes at most about 2,700 bytes. A
// character has up to four.
const LONGEST_PATH = 500;
const PATH_IS_TOO_LONG = new RegExp(`^.{${LONGEST_PATH + 1}}`, 'su');

// In deck order: slide pictures, the pictures of elements, then the logo of a deck that was made
// from a brief. A reference without a path
// names no file and is skipped. A picture that is used twice is listed once.
export function deckFileReferences(deck: Deck): FileReference[] {
  const backgrounds = deck.units.map((unit) => unit.background);
  const rasters = Object.values(deck.elements).map((element) => element.raster);
  const logo = deck.brand?.logo ?? null;
  const references = new Map<string, FileReference>();
  for (const asset of [...backgrounds, ...rasters, logo]) {
    if (asset !== null && asset.path !== null) {
      const reference = { path: asset.path, sha256: asset.sha256, mediaType: asset.media_type };
      // Keyed by everything it says: two references that disagree are both kept, to be refused.
      references.set(JSON.stringify(reference), reference);
    }
  }
  return [...references.values()];
}

// The hash of the PowerPoint file a deck was read from, or null when it names none. `source` is a
// free record, so a stranger may have written anything there.
export function pptxSourceSha256(source: Record<string, unknown>): string | null {
  const { format, sha256 } = source;
  return format === 'pptx' && typeof sha256 === 'string' && SHA256.test(sha256) ? sha256 : null;
}

// Null when every reference is safe and its file is there with the promised contents.
export function checkDeckFiles(references: readonly FileReference[], files: readonly LocalFile[]): ProjectRefusal | null {
  const listedTwice = refuseListedTwice(files);
  if (listedTwice !== null) {
    return listedTwice;
  }
  const filesByPath = new Map(files.map((file) => [file.path, file]));
  const hashesByPath = new Map<string, string>();
  for (const reference of references) {
    const earlierHash = hashesByPath.get(reference.path) ?? reference.sha256;
    hashesByPath.set(reference.path, reference.sha256);
    const refusal = checkReference(reference, earlierHash) ?? checkFile(reference, filesByPath.get(reference.path));
    if (refusal !== null) {
      return refusal;
    }
  }
  return null;
}

export function refuseListedTwice(files: readonly LocalFile[]): ProjectRefusal | null {
  const listedPaths = new Set<string>();
  for (const { path } of files) {
    if (listedPaths.has(path)) {
      return refusal('invalid_document', `The file ${quoted(path, LONG_TEXT)} is listed twice, so it is not clear which one to save.`);
    }
    listedPaths.add(path);
  }
  return null;
}

function checkReference({ path, sha256, mediaType }: FileReference, earlierHash: string): ProjectRefusal | null {
  const shownPath = quoted(path, LONG_TEXT);
  // Only `assets/`: a deck must not be able to replace plan.json when the project is opened.
  if (!isSafeRelativePath(path) || !path.startsWith('assets/') || HALF_CHARACTER.test(path)) {
    return refusal('unsafe_file_path', `deck.json names the file ${shownPath}, which is not a path inside the assets folder.`);
  }
  if (PATH_IS_TOO_LONG.test(path)) {
    return refusal('unsafe_file_path', `deck.json names the file ${shownPath}, whose path is longer than ${LONGEST_PATH} characters, so it cannot be saved.`);
  }
  if (!SHA256.test(sha256)) {
    return refusal('invalid_document', `deck.json gives no usable sha256 for the file ${shownPath}.`);
  }
  if (sha256 !== earlierHash) {
    return refusal('invalid_document', `deck.json gives two different hashes for the file ${shownPath}.`);
  }
  if (!ALLOWED_MEDIA_TYPES.includes(mediaType)) {
    return refusal('invalid_document', `deck.json gives the file ${shownPath} the type ${quoted(mediaType)}, which is not a picture type that can be saved.`);
  }
  return null;
}

function checkFile({ path, sha256, mediaType }: FileReference, file: LocalFile | undefined): ProjectRefusal | null {
  const shownPath = quoted(path, LONG_TEXT);
  if (file === undefined) {
    return refusal('file_missing', `The file ${shownPath}, which deck.json names, is missing.`);
  }
  if (file.sha256 !== sha256) {
    return refusal('file_changed', `The file ${shownPath} is not the one deck.json describes: its contents have changed.`);
  }
  if (file.mediaType !== mediaType) {
    return refusal('invalid_document', `deck.json says that the file ${shownPath} is ${mediaType}, but its contents are ${quoted(file.mediaType)}.`);
  }
  return null;
}

function refusal(code: ProjectRefusalCode, message: string): ProjectRefusal {
  return { code, message };
}
