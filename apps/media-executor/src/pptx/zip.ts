// Opens a .pptx file (a zip archive of XML and media parts) with the same
// limits and guards as the reference's `_validate_pptx_zip` (ing:13-31).
// A deck is untrusted input: every refusal is a DeckReadError with a code,
// nothing is written to disk, and nothing is decompressed past its declared size.
import { crc32 } from 'node:zlib';
import yauzl from 'yauzl';
import type { Entry, ZipFile } from 'yauzl';
import { DeckReadError } from '../errors.ts';

// The largest total of declared uncompressed sizes accepted (500 MB, ing:9).
// The check is `total >= limit`, so a total of exactly 500 MB is refused.
export const MAX_DECOMPRESSED_BYTES = 500_000_000;

// How much of each .xml/.rels part is scanned for DOCTYPE/ENTITY (ing:29).
export const XML_HEADER_SCAN_BYTES = 2048;

export interface PptxPackage {
  // Every part's bytes, keyed by zip entry name (`ppt/slides/slide1.xml`,
  // never with a leading slash), in the order the zip lists them.
  readonly parts: ReadonlyMap<string, Uint8Array>;
}

interface ListedEntry {
  name: string;
  entry: Entry;
}

export interface PackageLimits {
  // Which parts to read. The others are never unpacked.
  isWanted(name: string): boolean;
  // The largest total of the wanted parts' declared sizes.
  maxBytes: number;
}

const WHOLE_DECK: PackageLimits = { isWanted: () => true, maxBytes: MAX_DECOMPRESSED_BYTES };

export async function openPptxPackage(bytes: Uint8Array, limits: PackageLimits = WHOLE_DECK): Promise<PptxPackage> {
  const zipFile = await openZip(bytes);
  try {
    const allEntries = await listEntries(zipFile);
    const listedEntries = allEntries.filter(({ name }) => limits.isWanted(name));
    checkDeclaredTotal(listedEntries, limits.maxBytes);

    // First pass, as the reference does: check each name and, for XML parts,
    // read the part and scan its header. Reading happens in zip order, so the
    // first offending entry is the one reported.
    const xmlParts = new Map<string, Uint8Array>();
    for (const { name, entry } of listedEntries) {
      checkEntryName(name);
      if (isXmlPartName(name)) {
        const data = await readEntry(zipFile, entry, name);
        checkXmlHeader(name, data);
        xmlParts.set(name, data);
      }
    }

    // Second pass: python-pptx then reads every part into memory, media included.
    const parts = new Map<string, Uint8Array>();
    for (const { name, entry } of listedEntries) {
      const alreadyRead = xmlParts.get(name);
      const data = alreadyRead ?? (await readEntry(zipFile, entry, name));
      parts.set(name, data);
    }
    return { parts };
  } finally {
    zipFile.close();
  }
}

async function openZip(bytes: Uint8Array): Promise<ZipFile> {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    return await yauzl.fromBufferPromise(buffer, {
      lazyEntries: true,
      validateEntrySizes: true,
      // Names are decoded below with yauzl's own decoder, after the reference's
      // checks, so that `..` and `/` are reported with the reference's messages
      // and after the size check, in the reference's order.
      decodeStrings: false,
    });
  } catch {
    throw new DeckReadError('not_a_zip', 'Invalid PPTX file: not a valid ZIP archive');
  }
}

// Reads the central directory only; no entry data is touched here.
// Python's ZipFile constructor reads the whole central directory, so a damaged
// directory record fails there and the reference reports it as "not a valid
// ZIP archive" (ing:16-18). Listing the entries is that same step here.
async function listEntries(zipFile: ZipFile): Promise<ListedEntry[]> {
  const listedEntries: ListedEntry[] = [];
  try {
    for await (const entry of zipFile.eachEntry()) {
      // strictFileNames on: a `\` stays in the name, as in Python's zipfile on
      // POSIX, and yauzl's name check then refuses it (see checkEntryName).
      const name = yauzl.getFileNameLowLevel(entry.generalPurposeBitFlag, entry.fileNameRaw, entry.extraFields, true);
      listedEntries.push({ name, entry });
    }
  } catch (error) {
    throw new DeckReadError('not_a_zip', 'Invalid PPTX file: not a valid ZIP archive', { cause: error });
  }
  return listedEntries;
}

function checkDeclaredTotal(listedEntries: ListedEntry[], maxBytes: number): void {
  let total = 0;
  for (const { entry } of listedEntries) {
    total += entry.uncompressedSize;
  }
  if (total >= maxBytes) {
    throw new DeckReadError('too_large', `Decompressed size ${total} exceeds limit`);
  }
}

function checkEntryName(name: string): void {
  // `..` anywhere in the name, not only as a whole path segment, as the reference does.
  if (name.includes('..')) {
    throw new DeckReadError('unsafe_path', `Path traversal in zip: ${name}`);
  }
  if (name.startsWith('/')) {
    throw new DeckReadError('unsafe_path', `Absolute path in zip: ${name}`);
  }
  // yauzl's own rules on top: a backslash, or a drive letter such as `C:`.
  const yauzlRejection = yauzl.validateFileName(name);
  if (yauzlRejection !== null) {
    throw new DeckReadError('unsafe_path', `Unsafe path in zip: ${yauzlRejection}`);
  }
}

function isXmlPartName(name: string): boolean {
  return name.endsWith('.xml') || name.endsWith('.rels');
}

function checkXmlHeader(name: string, data: Uint8Array): void {
  // `latin1` maps each byte to one character, and only ASCII letters change
  // under toLowerCase in the markers searched for, matching Python's bytes.lower().
  const header = Buffer.from(data.subarray(0, XML_HEADER_SCAN_BYTES)).toString('latin1').toLowerCase();
  if (header.includes('<!doctype')) {
    throw new DeckReadError('forbidden_xml', `DOCTYPE declaration in ${name}`);
  }
  if (header.includes('<!entity')) {
    throw new DeckReadError('forbidden_xml', `ENTITY declaration in ${name}`);
  }
}

// Reads one entry fully into memory. With validateEntrySizes on, yauzl stops
// the stream as soon as inflation passes the declared size, so a lying entry
// cannot balloon. The CRC is checked too, as Python's zipfile does on read.
async function readEntry(zipFile: ZipFile, entry: Entry, name: string): Promise<Uint8Array> {
  // The plain message names the part; yauzl's or zlib's technical reason is
  // kept on `cause` for logs.
  const damagedMessage = `Invalid PPTX file: ${name} is damaged`;
  let data: Buffer;
  try {
    const stream = await zipFile.openReadStreamPromise(entry);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(chunk as Buffer);
    }
    data = Buffer.concat(chunks);
  } catch (error) {
    throw new DeckReadError('corrupt_zip', damagedMessage, { cause: error });
  }
  if (crc32(data) !== entry.crc32) {
    throw new DeckReadError('corrupt_zip', damagedMessage, { cause: new Error('checksum mismatch') });
  }
  return data;
}
