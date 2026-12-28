import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { pngChunk } from '../testing/png.ts';
import { isCompletePng } from './png-check.ts';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function header(width: number, height: number, bitDepth: number, colorType: number, interlace = 0): Buffer {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data.set([bitDepth, colorType, 0, 0, interlace], 8);
  return pngChunk('IHDR', data);
}
const imageData = (bytes: Uint8Array): Buffer => pngChunk('IDAT', deflateSync(bytes));
const png = (...chunks: Buffer[]): Uint8Array => new Uint8Array(Buffer.concat([SIGNATURE, ...chunks, pngChunk('IEND', Buffer.alloc(0))]));

test('a picture of every colour type and depth is complete when it holds all its rows', () => {
  // A 5 x 3 picture: three rows of one filter byte and the pixels, in whole bytes.
  const bytesPerRow: [number, number, number][] = [[1, 0, 1], [4, 0, 3], [16, 0, 10], [8, 2, 15], [16, 2, 30], [8, 4, 10], [8, 6, 20], [16, 6, 40]];
  for (const [bitDepth, colorType, bytes] of bytesPerRow) {
    const rows = Buffer.alloc(3 * (1 + bytes));
    assert.equal(isCompletePng(png(header(5, 3, bitDepth, colorType), imageData(rows))), true, `${bitDepth} ${colorType}`);
    assert.equal(isCompletePng(png(header(5, 3, bitDepth, colorType), imageData(rows.subarray(1)))), false);
  }
  const palette = pngChunk('PLTE', Buffer.alloc(6));
  assert.equal(isCompletePng(png(header(5, 3, 2, 3), palette, imageData(Buffer.alloc(9)))), true);
});

test('an interlaced picture is complete when its seven passes are', () => {
  // 5 x 3 in grey bytes. Pixels per row: 1 | 1 | none | 1 | 3 | 2, 2 | 5 (15 in all), and one filter byte each.
  const length = 2 + 2 + 0 + 2 + 4 + (3 + 3) + 6;
  assert.equal(isCompletePng(png(header(5, 3, 8, 0, 1), imageData(Buffer.alloc(length)))), true);
  assert.equal(isCompletePng(png(header(5, 3, 8, 0, 1), imageData(Buffer.alloc(length - 1)))), false);
});

test('a broken picture is refused although every checksum is right', () => {
  const good = header(5, 3, 8, 0);
  const rows = Buffer.alloc(18);
  assert.equal(isCompletePng(png(good, imageData(rows))), true);
  const packed = deflateSync(rows);
  const profile = pngChunk('iCCP', Buffer.concat([Buffer.from('name\0\0'), deflateSync(Buffer.from('a profile'))]));
  assert.equal(isCompletePng(png(good, profile, pngChunk('IDAT', packed.subarray(0, 5)), pngChunk('IDAT', packed.subarray(5)))), true);
  const broken: [string, Uint8Array][] = [
    ['no picture data', png(good)],
    ['empty picture data', png(good, pngChunk('IDAT', Buffer.alloc(0)))],
    ['data that does not unpack', png(good, pngChunk('IDAT', Buffer.from('not packed')))],
    ['half the rows', png(good, imageData(rows.subarray(0, 9)))],
    ['more than fits', png(good, imageData(Buffer.alloc(50_000_000)))],
    ['a filter that does not exist', png(good, imageData(Buffer.alloc(18, 9)))],
    ['a depth that does not exist', png(header(5, 3, 7, 0), imageData(rows))],
    ['a colour type that does not exist', png(header(5, 3, 8, 5), imageData(rows))],
    ['two headers', png(good, good, imageData(rows))],
    ['a palette picture with no palette', png(header(5, 3, 8, 3), imageData(rows))],
    ['a palette after the data', png(header(5, 3, 8, 3), imageData(rows), pngChunk('PLTE', Buffer.alloc(3)))],
    ['an empty palette', png(header(5, 3, 8, 3), pngChunk('PLTE', Buffer.alloc(0)), imageData(rows))],
    ['two palettes', png(header(5, 3, 8, 3), pngChunk('PLTE', Buffer.alloc(3)), pngChunk('PLTE', Buffer.alloc(3)), imageData(rows))],
    ['more colours than the depth allows', png(header(5, 3, 1, 3), pngChunk('PLTE', Buffer.alloc(9)), imageData(Buffer.alloc(6)))],
    ['a needed chunk that nobody knows', png(good, pngChunk('ABCD', Buffer.alloc(1)), imageData(rows))],
    ['a chunk between the picture data', png(good, pngChunk('IDAT', packed.subarray(0, 5)), pngChunk('tEXt', Buffer.from('a\0b')), pngChunk('IDAT', packed.subarray(5)))],
    ['a colour profile that does not unpack', png(good, pngChunk('iCCP', Buffer.from('name\0\0not packed')), imageData(rows))],
    ['bytes after the end', new Uint8Array([...png(good, imageData(rows)), 0])],
  ];
  for (const [name, bytes] of broken) {
    assert.equal(isCompletePng(bytes), false, name);
  }
});
