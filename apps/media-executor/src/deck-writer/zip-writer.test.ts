import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openPptxPackage } from '../pptx/zip.ts';
import { writeZip } from './zip-writer.ts';

const ENTRIES = [
  { name: '[Content_Types].xml', data: '<Types/>' },
  { name: 'ppt/media/logo.png', data: new Uint8Array([0, 1, 2, 255]) },
  { name: 'ppt/slides/slide1.xml', data: `<a>${'é&amp;'.repeat(500)}</a>` },
];

test('the existing deck reader opens the archive and gets the same bytes in the same order', async () => {
  const { parts } = await openPptxPackage(writeZip(ENTRIES));
  assert.deepEqual([...parts.keys()], ENTRIES.map((entry) => entry.name));
  for (const entry of ENTRIES) {
    assert.deepEqual(Buffer.from(parts.get(entry.name) as Uint8Array), Buffer.from(entry.data as string));
  }
});

test('the archive holds no clock time: two writes are byte-identical', async () => {
  const first = writeZip(ENTRIES);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(writeZip(ENTRIES), first);
  // MS-DOS time 00:00 and date 1980-01-01, at bytes 10 to 13 of the first local header.
  assert.deepEqual([...first.subarray(10, 14)], [0, 0, 0x21, 0]);
});
