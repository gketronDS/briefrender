// A tiny PNG writer and reader for tests: 8-bit RGB, no interlacing, which
// is what pdftoppm writes.
import { crc32, deflateSync, inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const BYTES_PER_PIXEL = 3;

export interface Pixels {
  width: number;
  height: number;
  // Red, green and blue bytes, row by row.
  rgb: Uint8Array;
}

export function pngChunk(type: string, data: Uint8Array): Buffer {
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(typeAndData));
  return Buffer.concat([length, typeAndData, checksum]);
}

export interface PngHeader {
  width: number;
  height: number;
  bitDepth: number;
  // 2 is RGB, 6 is RGB with opacity.
  colorType: number;
}

// `imageData` is written as it is, so a test can also make a picture that is damaged inside.
export function pngFile(picture: PngHeader, imageData: Uint8Array): Uint8Array {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(picture.width, 0);
  header.writeUInt32BE(picture.height, 4);
  header.set([picture.bitDepth, picture.colorType, 0, 0, 0], 8); // default compression and filters, no interlacing
  return new Uint8Array(Buffer.concat([SIGNATURE, pngChunk('IHDR', header), pngChunk('IDAT', imageData), pngChunk('IEND', Buffer.alloc(0))]));
}

export function pngOf(width: number, height: number, imageData?: Uint8Array): Uint8Array {
  const data = imageData ?? deflateSync(Buffer.alloc((1 + width * BYTES_PER_PIXEL) * height, 0x40).map((byte, index) => (index % (1 + width * BYTES_PER_PIXEL) === 0 ? 0 : byte)));
  return pngFile({ width, height, bitDepth: 8, colorType: 2 }, data);
}

export function decodePng(bytes: Uint8Array): Pixels {
  const file = Buffer.from(bytes);
  const width = file.readUInt32BE(16);
  const height = file.readUInt32BE(20);
  if (file[24] !== 8 || file[25] !== 2 || file[28] !== 0) {
    throw new Error('only 8-bit RGB PNG files without interlacing can be read here');
  }
  const imageData: Buffer[] = [];
  for (let offset = 8; offset < file.length; ) {
    const length = file.readUInt32BE(offset);
    if (file.toString('ascii', offset + 4, offset + 8) === 'IDAT') {
      imageData.push(file.subarray(offset + 8, offset + 8 + length));
    }
    offset += 12 + length;
  }
  return { width, height, rgb: unfilter(inflateSync(Buffer.concat(imageData)), width, height) };
}

// Each PNG row starts with a filter number; undo filters 0 to 4 (PNG specification, section 9).
function unfilter(filtered: Uint8Array, width: number, height: number): Uint8Array {
  const stride = width * BYTES_PER_PIXEL;
  const rgb = new Uint8Array(stride * height);
  for (let row = 0; row < height; row += 1) {
    const filter = filtered[row * (stride + 1)];
    for (let column = 0; column < stride; column += 1) {
      const at = row * stride + column;
      const left = column >= BYTES_PER_PIXEL ? (rgb[at - BYTES_PER_PIXEL] as number) : 0;
      const up = row > 0 ? (rgb[at - stride] as number) : 0;
      const upLeft = row > 0 && column >= BYTES_PER_PIXEL ? (rgb[at - stride - BYTES_PER_PIXEL] as number) : 0;
      let prediction = 0;
      if (filter === 1) prediction = left;
      if (filter === 2) prediction = up;
      if (filter === 3) prediction = (left + up) >> 1;
      if (filter === 4) prediction = paeth(left, up, upLeft);
      rgb[at] = (filtered[row * (stride + 1) + 1 + column] as number) + prediction;
    }
  }
  return rgb;
}

function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft;
  const distances = [Math.abs(estimate - left), Math.abs(estimate - up), Math.abs(estimate - upLeft)];
  const smallest = Math.min(...distances);
  if (distances[0] === smallest) return left;
  return distances[1] === smallest ? up : upLeft;
}
