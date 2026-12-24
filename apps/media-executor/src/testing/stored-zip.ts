// Test helpers that write zip archives byte by byte, so tests can build hostile
// or damaged decks (lying size fields, unsafe names, forbidden XML) without
// committing binary fixtures. Only what the tests need is supported: no zip64,
// no encryption, no comments, one fixed timestamp.
import { crc32, deflateRawSync } from 'node:zlib';
import { openPptxPackage } from '../pptx/zip.ts';

export interface StoredZipEntry {
  name: string;
  data: Uint8Array | string;
  // Compress the entry with deflate instead of storing it as is.
  deflate?: boolean;
  // A lie to write into the size fields. For a stored entry it replaces both
  // the compressed and the uncompressed size; for a deflated entry only the
  // uncompressed size, so the compressed bytes can still be located and read.
  declaredSize?: number;
}

const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_DIRECTORY_SIGNATURE = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50;
const VERSION_NEEDED = 20;
const UTF8_NAME_FLAG = 0x0800;
const METHOD_STORED = 0;
const METHOD_DEFLATED = 8;
// MS-DOS date for 1980-01-01 (year 0 since 1980, month 1, day 1); time 00:00.
const DOS_DATE_1980_01_01 = 0x0021;
const DOS_TIME_MIDNIGHT = 0;

interface PreparedEntry {
  nameBytes: Uint8Array;
  payload: Uint8Array;
  method: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function toBytes(data: Uint8Array | string): Uint8Array {
  if (typeof data === 'string') {
    return new TextEncoder().encode(data);
  }
  return data;
}

function prepareEntry(entry: StoredZipEntry): Omit<PreparedEntry, 'localHeaderOffset'> {
  const content = toBytes(entry.data);
  const method = entry.deflate === true ? METHOD_DEFLATED : METHOD_STORED;
  const payload = method === METHOD_DEFLATED ? new Uint8Array(deflateRawSync(content)) : content;

  let compressedSize = payload.length;
  let uncompressedSize = content.length;
  if (entry.declaredSize !== undefined) {
    uncompressedSize = entry.declaredSize;
    if (method === METHOD_STORED) {
      compressedSize = entry.declaredSize;
    }
  }

  return {
    nameBytes: new TextEncoder().encode(entry.name),
    payload,
    method,
    crc: crc32(content),
    compressedSize,
    uncompressedSize,
  };
}

function localFileHeader(entry: PreparedEntry): Buffer {
  const header = Buffer.alloc(30);
  header.writeUInt32LE(LOCAL_FILE_HEADER_SIGNATURE, 0);
  header.writeUInt16LE(VERSION_NEEDED, 4);
  header.writeUInt16LE(UTF8_NAME_FLAG, 6);
  header.writeUInt16LE(entry.method, 8);
  header.writeUInt16LE(DOS_TIME_MIDNIGHT, 10);
  header.writeUInt16LE(DOS_DATE_1980_01_01, 12);
  header.writeUInt32LE(entry.crc, 14);
  header.writeUInt32LE(entry.compressedSize, 18);
  header.writeUInt32LE(entry.uncompressedSize, 22);
  header.writeUInt16LE(entry.nameBytes.length, 26);
  header.writeUInt16LE(0, 28); // extra field length
  return header;
}

function centralDirectoryHeader(entry: PreparedEntry): Buffer {
  const header = Buffer.alloc(46);
  header.writeUInt32LE(CENTRAL_DIRECTORY_SIGNATURE, 0);
  header.writeUInt16LE(VERSION_NEEDED, 4); // version made by
  header.writeUInt16LE(VERSION_NEEDED, 6);
  header.writeUInt16LE(UTF8_NAME_FLAG, 8);
  header.writeUInt16LE(entry.method, 10);
  header.writeUInt16LE(DOS_TIME_MIDNIGHT, 12);
  header.writeUInt16LE(DOS_DATE_1980_01_01, 14);
  header.writeUInt32LE(entry.crc, 16);
  header.writeUInt32LE(entry.compressedSize, 20);
  header.writeUInt32LE(entry.uncompressedSize, 24);
  header.writeUInt16LE(entry.nameBytes.length, 28);
  // 30: extra length, 32: comment length, 34: disk, 36: internal attrs,
  // 38: external attrs, all zero (Buffer.alloc fills with zeros).
  header.writeUInt32LE(entry.localHeaderOffset, 42);
  return header;
}

function endOfCentralDirectory(entryCount: number, directorySize: number, directoryOffset: number): Buffer {
  const record = Buffer.alloc(22);
  record.writeUInt32LE(END_OF_CENTRAL_DIRECTORY_SIGNATURE, 0);
  // 4: this disk, 6: disk with the directory, both zero.
  record.writeUInt16LE(entryCount, 8);
  record.writeUInt16LE(entryCount, 10);
  record.writeUInt32LE(directorySize, 12);
  record.writeUInt32LE(directoryOffset, 16);
  // 20: comment length, zero.
  return record;
}

// Writes the entries, in order, as a zip archive.
export function makeStoredZip(entries: StoredZipEntry[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const prepared: PreparedEntry[] = [];
  let offset = 0;

  for (const entry of entries) {
    const preparedEntry: PreparedEntry = { ...prepareEntry(entry), localHeaderOffset: offset };
    const header = localFileHeader(preparedEntry);
    chunks.push(header, preparedEntry.nameBytes, preparedEntry.payload);
    offset += header.length + preparedEntry.nameBytes.length + preparedEntry.payload.length;
    prepared.push(preparedEntry);
  }

  const directoryOffset = offset;
  for (const preparedEntry of prepared) {
    const header = centralDirectoryHeader(preparedEntry);
    chunks.push(header, preparedEntry.nameBytes);
    offset += header.length + preparedEntry.nameBytes.length;
  }
  const directorySize = offset - directoryOffset;
  chunks.push(endOfCentralDirectory(prepared.length, directorySize, directoryOffset));

  return new Uint8Array(Buffer.concat(chunks));
}

// Rewrites a deck entry by entry. `edit` receives each entry's name and bytes
// and returns the new content, or null to leave the entry out.
export async function rezipWith(
  pptx: Uint8Array,
  edit: (name: string, data: Uint8Array) => Uint8Array | string | null,
): Promise<Uint8Array> {
  const pkg = await openPptxPackage(pptx);
  const editedEntries: StoredZipEntry[] = [];
  for (const [name, data] of pkg.parts) {
    const editedData = edit(name, data);
    if (editedData !== null) {
      editedEntries.push({ name, data: editedData });
    }
  }
  return makeStoredZip(editedEntries);
}
