// Pictures taken out of a deck: how the reference recognises them, names them
// and stores them (ing:10, ing:41-61, dp:35-63, dp:314-320). A stored file's
// name comes only from its content hash and its media type, never from a part
// name in the zip, so nothing in the deck chooses where a file is written.
import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AssetRef } from '../../../../packages/contracts/src/deck.ts';

// The folder, inside the output folder, that holds extracted pictures.
export const ASSETS_DIR_NAME = 'assets';

// The reference's IMAGE_MAGIC (ing:10). Any file that starts with `RIFF` counts,
// not only WebP: a known quirk.
const IMAGE_MAGIC: readonly Uint8Array[] = [
  bytesOf([0x89, 0x50, 0x4e, 0x47]), // \x89PNG
  bytesOf([0xff, 0xd8, 0xff]), // JPEG
  asciiBytes('GIF87a'),
  asciiBytes('GIF89a'),
  asciiBytes('BM'),
  asciiBytes('RIFF'),
];

// The reference's _MEDIA_TYPE_MAGIC (dp:35-41), checked in this order after WebP.
const MEDIA_TYPE_MAGIC: readonly [Uint8Array, string][] = [
  [bytesOf([0x89, 0x50, 0x4e, 0x47]), 'image/png'],
  [bytesOf([0xff, 0xd8, 0xff]), 'image/jpeg'],
  [asciiBytes('GIF87a'), 'image/gif'],
  [asciiBytes('GIF89a'), 'image/gif'],
  [asciiBytes('BM'), 'image/bmp'],
];

const RIFF = asciiBytes('RIFF');
const WEBP = asciiBytes('WEBP');
// In a RIFF file, bytes 4-8 hold its size and bytes 8-12 its form type.
const RIFF_FORM_TYPE_OFFSET = 8;

const UNKNOWN_MEDIA_TYPE = 'application/octet-stream';

// The reference's _MEDIA_TYPE_EXT (dp:43-49); `.bin` for anything else.
const EXTENSION_FOR_MEDIA_TYPE = new Map<string, string>([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/gif', '.gif'],
  ['image/bmp', '.bmp'],
  ['image/webp', '.webp'],
]);
const UNKNOWN_EXTENSION = '.bin';

// The reference keeps a picture only when this is true (ing:56-57). Only the
// first bytes are checked: a truncated file with the right start is kept.
export function isRecognisedImage(bytes: Uint8Array): boolean {
  return IMAGE_MAGIC.some((magic) => startsWith(bytes, magic, 0));
}

export function sniffMediaType(bytes: Uint8Array): string {
  if (startsWith(bytes, RIFF, 0) && startsWith(bytes, WEBP, RIFF_FORM_TYPE_OFFSET)) {
    return 'image/webp';
  }
  for (const [magic, mediaType] of MEDIA_TYPE_MAGIC) {
    if (startsWith(bytes, magic, 0)) {
      return mediaType;
    }
  }
  return UNKNOWN_MEDIA_TYPE;
}

export function extensionForMediaType(mediaType: string): string {
  return EXTENSION_FOR_MEDIA_TYPE.get(mediaType) ?? UNKNOWN_EXTENSION;
}

// Lower-case hex sha256. A string is hashed as its UTF-8 bytes, as the
// reference's `text.encode()` does.
export function sha256Hex(data: Uint8Array | string): string {
  const hash = createHash('sha256');
  if (typeof data === 'string') {
    hash.update(data, 'utf8');
  } else {
    hash.update(data);
  }
  return hash.digest('hex');
}

// The reference to a stored picture, worked out without touching the disk:
// the hash, the media type and the path relative to the output folder.
export function assetRefFor(bytes: Uint8Array, mediaType: string): AssetRef {
  const sha256 = sha256Hex(bytes);
  const fileName = `${sha256}${extensionForMediaType(mediaType)}`;
  return { sha256, media_type: mediaType, path: `${ASSETS_DIR_NAME}/${fileName}`, url: null };
}

// Writes `<outputDir>/assets/<sha256><ext>` unless it already exists (the same
// bytes always give the same name), and returns a reference whose path is
// relative to the output folder.
export async function storeAsset(outputDir: string, bytes: Uint8Array, mediaType: string): Promise<AssetRef> {
  const assetRef = assetRefFor(bytes, mediaType);
  await mkdir(join(outputDir, ASSETS_DIR_NAME), { recursive: true });
  await writeIfAbsent(join(outputDir, assetRef.path as string), bytes);
  return assetRef;
}

// Writes the bytes under a temporary name in the same folder first, then
// renames that file to its final name. On one file system a rename is a
// single step, so the final name only ever holds a complete file: if a write
// is cut short (Ctrl-C, a full disk), what is left is a temporary file, never
// a truncated picture that later runs would take as already stored.
// When the final name already exists, the same bytes are already there (the
// name is their hash), so it is left alone and the temporary file removed.
async function writeIfAbsent(filePath: string, bytes: Uint8Array): Promise<void> {
  // Unique to this process and this call, so two writers never share it.
  const temporaryPath = `${filePath}.${process.pid}-${randomUUID()}.tmp`;
  let renamed = false;
  try {
    await writeFile(temporaryPath, bytes, { flag: 'wx' });
    const alreadyStored = await fileExists(filePath);
    if (!alreadyStored) {
      await rename(temporaryPath, filePath);
      renamed = true;
    }
  } finally {
    if (!renamed) {
      // Also runs when writing failed part way; a missing file is fine.
      await rm(temporaryPath, { force: true });
    }
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function startsWith(bytes: Uint8Array, prefix: Uint8Array, offset: number): boolean {
  if (bytes.length < offset + prefix.length) {
    return false;
  }
  return prefix.every((byte, index) => bytes[offset + index] === byte);
}

function bytesOf(values: number[]): Uint8Array {
  return new Uint8Array(values);
}

function asciiBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}
