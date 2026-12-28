// Makes sure that a chart's saved PNG can be drawn. FFmpeg would stop at a picture that is damaged
// inside, long after the plan was paid for, and it shows see-through parts in their hidden colour,
// which is often black. So the picture is unpacked here, and see-through parts are laid on white.
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { isCompletePng } from '../brief-deck/png-check.ts';
import { readPngSize } from '../slide-images.ts';

export type ChartPicture = { png: Uint8Array } | { problem: 'unreadable' | 'see_through' };

// A small file can unpack to an enormous picture, which would have to be held in memory.
const MAX_SIDE_PX = 8_000;
const MAX_PIXELS = 25_000_000;
const UNREADABLE: ChartPicture = { problem: 'unreadable' };

// How many values a pixel has, by the PNG's colour type: grey, RGB, palette, grey and opacity,
// RGB and opacity.
const VALUES_PER_PIXEL = new Map([[0, 1], [2, 3], [3, 1], [4, 2], [6, 4]]);
// The numbers of bits that each colour type may have.
const BIT_DEPTHS = new Map([[0, [1, 2, 4, 8, 16]], [2, [8, 16]], [3, [1, 2, 4, 8]], [4, [8, 16]], [6, [8, 16]]]);
const PALETTE = 3;
const GREY_WITH_OPACITY = 4;
const RGB_WITH_OPACITY = 6;

export function usableChartPicture(bytes: Uint8Array | null): ChartPicture {
  const size = bytes === null ? null : readPngSize(bytes);
  if (bytes === null || size === null) {
    return UNREADABLE;
  }
  const { width, height } = size;
  if (width < 1 || height < 1 || Math.max(width, height) > MAX_SIDE_PX || width * height > MAX_PIXELS) {
    return UNREADABLE;
  }
  // Only now that the size is known to be small, because this unpacks the picture.
  if (!isCompletePng(bytes)) {
    return UNREADABLE;
  }
  const { imageData, hasPalette, hasSeeThroughColour } = readChunks(bytes);
  const [bitDepth = 0, colorType = 0, compression, filterMethod, interlacing = 0] = bytes.subarray(24, 29);
  const isKnownKind = BIT_DEPTHS.get(colorType)?.includes(bitDepth) === true && compression === 0 && filterMethod === 0 && interlacing <= 1;
  if (!isKnownKind || (colorType === PALETTE && !hasPalette)) {
    return UNREADABLE;
  }
  const bitsPerPixel = (VALUES_PER_PIXEL.get(colorType) ?? 0) * bitDepth;
  const passes = interlacing === 0 ? [{ width, height }] : interlacedPasses(width, height);
  const rowBytes = (pass: { width: number }): number => Math.ceil((pass.width * bitsPerPixel) / 8);
  const rows = unpacked(imageData, passes.reduce((sum, pass) => sum + (rowBytes(pass) + 1) * pass.height, 0));
  if (rows === null || !hasKnownFilters(rows, passes, rowBytes)) {
    return UNREADABLE;
  }

  const hasOpacity = colorType === GREY_WITH_OPACITY || colorType === RGB_WITH_OPACITY;
  if (!hasOpacity && !hasSeeThroughColour) {
    return { png: bytes };
  }
  // The kind that plotting libraries save. The others are rare.
  if (colorType !== RGB_WITH_OPACITY || bitDepth !== 8 || interlacing !== 0) {
    return { problem: 'see_through' };
  }
  const onWhite = laidOnWhite(rows, width, height);
  return { png: onWhite === null ? bytes : rgbPng(onWhite, width, height) };
}

const FIRST_CHUNK = 8;
const CHUNK_OVERHEAD = 12;

// isCompletePng has already checked that every chunk is whole.
function readChunks(bytes: Uint8Array): { imageData: Buffer; hasPalette: boolean; hasSeeThroughColour: boolean } {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const imageData: Buffer[] = [];
  let hasPalette = false;
  let hasSeeThroughColour = false;
  for (let offset = FIRST_CHUNK; offset < file.length; ) {
    const length = file.readUInt32BE(offset);
    const type = file.toString('latin1', offset + 4, offset + 8);
    if (type === 'IDAT') {
      imageData.push(file.subarray(offset + 8, offset + 8 + length));
    }
    hasPalette ||= type === 'PLTE';
    hasSeeThroughColour ||= type === 'tRNS';
    offset += CHUNK_OVERHEAD + length;
  }
  return { imageData: Buffer.concat(imageData), hasPalette, hasSeeThroughColour };
}

// Null when the data is damaged, or not exactly as long as the picture's size asks for.
function unpacked(imageData: Buffer, expectedLength: number): Uint8Array | null {
  try {
    const rows = inflateSync(imageData, { maxOutputLength: Math.max(1, expectedLength) });
    return rows.length === expectedLength ? rows : null;
  } catch {
    return null;
  }
}

// An interlaced PNG holds seven smaller pictures: where each starts, and its steps.
const PASSES = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const;

function interlacedPasses(width: number, height: number): { width: number; height: number }[] {
  return PASSES.map(([left, top, stepX, stepY]) => ({ width: Math.ceil((width - left) / stepX), height: Math.ceil((height - top) / stepY) }))
    .filter((pass) => pass.width > 0 && pass.height > 0);
}

// Each row starts with the number of its filter, 0 to 4.
function hasKnownFilters(rows: Uint8Array, passes: { width: number; height: number }[], rowBytes: (pass: { width: number }) => number): boolean {
  let offset = 0;
  for (const pass of passes) {
    for (let row = 0; row < pass.height; row += 1) {
      if ((rows[offset] ?? 5) > 4) {
        return false;
      }
      offset += rowBytes(pass) + 1;
    }
  }
  return true;
}

const RGBA = 4;
const RGB = 3;

// The rows without their filters (PNG specification, section 9), as RGB on white. Null when
// nothing is see-through.
function laidOnWhite(rows: Uint8Array, width: number, height: number): Uint8Array | null {
  const stride = width * RGBA;
  const outputStride = width * RGB + 1; // a 0 first: no filter
  const output = new Uint8Array(outputStride * height);
  let previous = new Uint8Array(stride);
  let current = new Uint8Array(stride);
  let isSeeThrough = false;
  for (let row = 0; row < height; row += 1) {
    const start = row * (stride + 1);
    const filter = rows[start] as number;
    for (let at = 0; at < stride; at += 1) {
      const left = at >= RGBA ? (current[at - RGBA] as number) : 0;
      const up = previous[at] as number;
      const upLeft = at >= RGBA ? (previous[at - RGBA] as number) : 0;
      current[at] = (rows[start + 1 + at] as number) + predicted(filter, left, up, upLeft);
    }
    for (let pixel = 0; pixel < width; pixel += 1) {
      const opacity = current[pixel * RGBA + 3] as number;
      isSeeThrough ||= opacity < 255;
      for (let colour = 0; colour < RGB; colour += 1) {
        const value = current[pixel * RGBA + colour] as number;
        output[row * outputStride + 1 + pixel * RGB + colour] = Math.round((value * opacity + 255 * (255 - opacity)) / 255);
      }
    }
    [previous, current] = [current, previous];
  }
  return isSeeThrough ? output : null;
}

function predicted(filter: number, left: number, up: number, upLeft: number): number {
  switch (filter) {
    case 1:
      return left;
    case 2:
      return up;
    case 3:
      return (left + up) >> 1;
    case 4: {
      const estimate = left + up - upLeft;
      const toLeft = Math.abs(estimate - left);
      const toUp = Math.abs(estimate - up);
      const toUpLeft = Math.abs(estimate - upLeft);
      if (toLeft <= toUp && toLeft <= toUpLeft) return left;
      return toUp <= toUpLeft ? up : upLeft;
    }
    default:
      return 0;
  }
}

function rgbPng(rows: Uint8Array, width: number, height: number): Uint8Array {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB, not interlaced
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return new Uint8Array(Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]));
}

function chunk(type: string, data: Uint8Array): Buffer {
  const typeAndData = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(typeAndData));
  return Buffer.concat([length, typeAndData, checksum]);
}
