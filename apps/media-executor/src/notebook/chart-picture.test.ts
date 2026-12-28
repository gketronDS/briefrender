import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { pngFile, pngOf } from '../testing/png.ts';
import { usableChartPicture } from './chart-picture.ts';

// A picture of 2 by 2 pixels with 4 bytes each (red, green, blue, opacity). Each row starts with
// the number of its filter.
function rgba(rows: number[][]): Uint8Array {
  return pngFile({ width: 2, height: rows.length, bitDepth: 8, colorType: 6 }, deflateSync(Uint8Array.from(rows.flat())));
}

function pixelsOf(png: Uint8Array): number[] {
  const file = Buffer.from(png);
  const start = file.indexOf('IDAT');
  return [...inflateSync(file.subarray(start + 4, start + 4 + file.readUInt32BE(start - 4)))];
}

test('a picture without see-through parts is kept byte for byte', () => {
  const plain = pngOf(8, 6);
  assert.deepEqual(usableChartPicture(plain), { png: plain });
  const opaque = rgba([[0, 1, 2, 3, 255, 4, 5, 6, 255]]);
  assert.deepEqual(usableChartPicture(opaque), { png: opaque });
});

test('see-through parts are laid on white, whatever filter the rows use', () => {
  const picture = usableChartPicture(rgba([
    [0, 0, 0, 0, 0, 10, 20, 30, 255],
    [1, 0, 0, 0, 128, 10, 20, 30, 127], // as the pixel to the left
    [2, 0, 0, 0, 127, 0, 0, 0, 0], // as the pixel above
    [3, 0, 0, 0, 128, 0, 0, 0, 0], // as the middle of both
    [4, 0, 0, 0, 0, 0, 0, 0, 0], // as the nearest of three
  ]));
  assert.ok('png' in picture);
  const pixels = pixelsOf(picture.png);
  assert.deepEqual(pixels.slice(0, 7), [0, 255, 255, 255, 10, 20, 30]);
  assert.deepEqual(pixels.slice(7, 14), [0, 127, 127, 127, 10, 20, 30]);
  assert.deepEqual(pixels.slice(14, 21), [0, 0, 0, 0, 10, 20, 30]);
  assert.equal(pixels.length, 5 * 7);
});

test('a picture whose data is damaged, short or not as announced is refused', () => {
  const header = { width: 2, height: 2, bitDepth: 8, colorType: 2 };
  assert.deepEqual(usableChartPicture(pngFile(header, Uint8Array.from([1, 2, 3]))), { problem: 'unreadable' });
  assert.deepEqual(usableChartPicture(pngFile(header, deflateSync(new Uint8Array(7)))), { problem: 'unreadable' });
  assert.deepEqual(usableChartPicture(pngFile(header, deflateSync(new Uint8Array(14).fill(9)))), { problem: 'unreadable' });
  assert.deepEqual(usableChartPicture(pngFile({ ...header, width: 9_000 }, deflateSync(new Uint8Array(1)))), { problem: 'unreadable' });
});

test('a picture packed in a way that FFmpeg does not know is refused', () => {
  const file = Buffer.from(pngOf(2, 2));
  file[26] = 1;
  file.writeUInt32BE(crc32(file.subarray(12, 29)), 29);
  assert.deepEqual(usableChartPicture(new Uint8Array(file)), { problem: 'unreadable' });
});
