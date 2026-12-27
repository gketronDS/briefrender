// Is this a PNG that every program will show whole? FFmpeg draws a broken picture as far as it
// goes and a browser refuses it, so a broken one is refused here, before any money is spent on
// a plan. The rules are those of the PNG specification, sections 5 and 7 to 11.
import { crc32, inflateSync } from 'node:zlib';

const SIGNATURE_BYTES = 8;
// Each chunk is a 4-byte length, a 4-byte type, the data and a 4-byte checksum.
const CHUNK_OVERHEAD_BYTES = 12;

interface Chunk {
  type: string;
  data: Buffer;
}

// What the IHDR chunk says about the picture.
interface Header {
  width: number;
  height: number;
  bitsPerPixel: number;
  usesPalette: boolean;
  isInterlaced: boolean;
}

// For each colour type: how many values a pixel has, and how many bits one value may have.
const COLOR_TYPES = new Map([
  [0, { valuesPerPixel: 1, bitDepths: [1, 2, 4, 8, 16] }], // grey
  [2, { valuesPerPixel: 3, bitDepths: [8, 16] }], // red, green, blue
  [3, { valuesPerPixel: 1, bitDepths: [1, 2, 4, 8] }], // a place in the palette
  [4, { valuesPerPixel: 2, bitDepths: [8, 16] }], // grey and transparency
  [6, { valuesPerPixel: 4, bitDepths: [8, 16] }], // red, green, blue and transparency
]);
const PALETTE_COLOR_TYPE = 3;

// An interlaced picture is stored as seven small ones. Each takes every `stepX`th pixel from
// `startX` on, and every `stepY`th row from `startY` on.
const INTERLACE_PASSES = [
  { startX: 0, startY: 0, stepX: 8, stepY: 8 },
  { startX: 4, startY: 0, stepX: 8, stepY: 8 },
  { startX: 0, startY: 4, stepX: 4, stepY: 8 },
  { startX: 2, startY: 0, stepX: 4, stepY: 4 },
  { startX: 0, startY: 2, stepX: 2, stepY: 4 },
  { startX: 1, startY: 0, stepX: 2, stepY: 2 },
  { startX: 0, startY: 1, stepX: 1, stepY: 2 },
];
const ONE_PASS = [{ startX: 0, startY: 0, stepX: 1, stepY: 1 }];

// The caller has checked the signature and the size, so the unpacked picture is of bounded size.
export function isCompletePng(bytes: Uint8Array): boolean {
  const chunks = readChunks(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  const header = chunks?.[0]?.type === 'IHDR' ? readHeader(chunks[0].data) : null;
  if (chunks === null || header === null || chunks.filter(({ type }) => type === 'IHDR').length > 1) {
    return false;
  }
  const paletteIndex = chunks.findIndex(({ type }) => type === 'PLTE');
  const dataIndex = chunks.findIndex(({ type }) => type === 'IDAT');
  if (header.usesPalette && (paletteIndex === -1 || paletteIndex > dataIndex)) {
    return false;
  }
  return holdsEveryRow(header, Buffer.concat(chunks.filter(({ type }) => type === 'IDAT').map(({ data }) => data)));
}

// Null when a checksum is wrong, or when the file does not end right after its IEND chunk.
function readChunks(file: Buffer): Chunk[] | null {
  const chunks: Chunk[] = [];
  let offset = SIGNATURE_BYTES;
  while (offset + CHUNK_OVERHEAD_BYTES <= file.length) {
    const checksumOffset = offset + 8 + file.readUInt32BE(offset);
    if (checksumOffset + 4 > file.length || crc32(file.subarray(offset + 4, checksumOffset)) !== file.readUInt32BE(checksumOffset)) {
      return null;
    }
    const type = file.toString('latin1', offset + 4, offset + 8);
    chunks.push({ type, data: file.subarray(offset + 8, checksumOffset) });
    offset = checksumOffset + 4;
    if (type === 'IEND') {
      return offset === file.length ? chunks : null;
    }
  }
  return null;
}

function readHeader(data: Buffer): Header | null {
  if (data.length !== 13) {
    return null;
  }
  const [bitDepth = 0, colorType = 0, compression, filterMethod, interlace] = data.subarray(8);
  const color = COLOR_TYPES.get(colorType);
  if (color === undefined || !color.bitDepths.includes(bitDepth) || compression !== 0 || filterMethod !== 0 || (interlace !== 0 && interlace !== 1)) {
    return null;
  }
  return {
    width: data.readUInt32BE(0),
    height: data.readUInt32BE(4),
    bitsPerPixel: color.valuesPerPixel * bitDepth,
    usesPalette: colorType === PALETTE_COLOR_TYPE,
    isInterlaced: interlace === 1,
  };
}

// Unpacks the picture data and compares its length with what the size asks for.
function holdsEveryRow(header: Header, packed: Buffer): boolean {
  // One entry for each row of each pass: how many bytes it takes.
  const rowLengths = (header.isInterlaced ? INTERLACE_PASSES : ONE_PASS).flatMap(({ startX, startY, stepX, stepY }) => {
    const columns = Math.ceil((header.width - startX) / stepX);
    const rows = Math.ceil((header.height - startY) / stepY);
    // A small interlaced picture has passes with nothing in them.
    if (columns <= 0 || rows <= 0) return [];
    return Array<number>(rows).fill(1 + Math.ceil((columns * header.bitsPerPixel) / 8));
  });
  const expectedLength = rowLengths.reduce((sum, length) => sum + length, 0);

  let unpacked: Buffer;
  try {
    // The limit stops a small file that unpacks to gigabytes.
    unpacked = inflateSync(packed, { maxOutputLength: expectedLength });
  } catch {
    return false;
  }
  if (unpacked.length !== expectedLength) {
    return false;
  }
  // Each row starts with the number of its filter, 0 to 4.
  let rowStart = 0;
  return rowLengths.every((length) => {
    const filter = unpacked[rowStart] ?? 0;
    rowStart += length;
    return filter <= 4;
  });
}
