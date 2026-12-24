// Writes a .pptx container: a plain zip with Node's own zlib. The same entries always give
// the same bytes (with the same zlib), because every timestamp is fixed and the order is
// the caller's. Only what a small deck needs: no zip64, no encryption, no comments.
import { crc32, deflateRawSync } from 'node:zlib';

export interface ZipEntry {
  // The part's path inside the zip, plain ASCII, written by our own code only.
  name: string;
  data: string | Uint8Array;
}

const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;
const VERSION_NEEDED = 20;
const METHOD_DEFLATE = 8;
// The earliest time a zip can hold: 1980-01-01 00:00.
const FIXED_TIME = 0;
const FIXED_DATE = 0x0021;
const COMPRESSION_LEVEL = 9;

export function writeZip(entries: ZipEntry[]): Uint8Array {
  const localRecords: Buffer[] = [];
  const directoryRecords: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'ascii');
    const content = Buffer.from(entry.data as string);
    const compressed = deflateRawSync(content, { level: COMPRESSION_LEVEL });
    const sharedFields = entryFields(content, compressed, name.length);

    const localHeader = Buffer.concat([uint32(LOCAL_HEADER_SIGNATURE), sharedFields]);
    localRecords.push(localHeader, name, compressed);
    directoryRecords.push(directoryRecord(sharedFields, offset), name);
    offset += localHeader.length + name.length + compressed.length;
  }

  const directory = Buffer.concat(directoryRecords);
  const end = endRecord(entries.length, directory.length, offset);
  return new Uint8Array(Buffer.concat([...localRecords, directory, end]));
}

// The 26 bytes that the local header and the central directory record have in common.
function entryFields(content: Buffer, compressed: Buffer, nameLength: number): Buffer {
  const fields = Buffer.alloc(26);
  fields.writeUInt16LE(VERSION_NEEDED, 0);
  fields.writeUInt16LE(0, 2); // no flags
  fields.writeUInt16LE(METHOD_DEFLATE, 4);
  fields.writeUInt16LE(FIXED_TIME, 6);
  fields.writeUInt16LE(FIXED_DATE, 8);
  fields.writeUInt32LE(crc32(content), 10);
  fields.writeUInt32LE(compressed.length, 14);
  fields.writeUInt32LE(content.length, 18);
  fields.writeUInt16LE(nameLength, 22);
  fields.writeUInt16LE(0, 24); // no extra field
  return fields;
}

function directoryRecord(sharedFields: Buffer, localHeaderOffset: number): Buffer {
  const versionMadeBy = Buffer.alloc(2);
  versionMadeBy.writeUInt16LE(VERSION_NEEDED, 0);
  // Comment length, disk number and file attributes stay zero.
  const tail = Buffer.alloc(14);
  tail.writeUInt32LE(localHeaderOffset, 10);
  return Buffer.concat([uint32(CENTRAL_HEADER_SIGNATURE), versionMadeBy, sharedFields, tail]);
}

function endRecord(entryCount: number, directorySize: number, directoryOffset: number): Buffer {
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_SIGNATURE, 0);
  end.writeUInt16LE(entryCount, 8);
  end.writeUInt16LE(entryCount, 10);
  end.writeUInt32LE(directorySize, 12);
  end.writeUInt32LE(directoryOffset, 16);
  return end;
}

function uint32(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value, 0);
  return bytes;
}
