import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { extensionForMediaType, isRecognisedImage, sha256Hex, sniffMediaType, storeAsset } from './assets.ts';

// Magic bytes followed by a little padding, so slices past the magic exist.
function withPadding(magic: number[] | string): Uint8Array {
  const head = typeof magic === 'string' ? [...magic].map((character) => character.charCodeAt(0)) : magic;
  return new Uint8Array([...head, 0, 0, 0, 0, 0, 0, 0, 0]);
}

// RIFF, a 4-byte size, then the form type at bytes 8-12.
function riff(formType: string): Uint8Array {
  return withPadding(`RIFF\x10\x00\x00\x00${formType}`);
}

test('recognises images by magic bytes and names them like the reference', () => {
  const cases: [string, Uint8Array, string][] = [
    ['PNG', withPadding([0x89, 0x50, 0x4e, 0x47]), '.png'],
    ['JPEG', withPadding([0xff, 0xd8, 0xff]), '.jpg'],
    ['GIF87a', withPadding('GIF87a'), '.gif'],
    ['GIF89a', withPadding('GIF89a'), '.gif'],
    ['BMP', withPadding('BM'), '.bmp'],
    ['WebP', riff('WEBP'), '.webp'],
  ];
  for (const [label, bytes, extension] of cases) {
    assert.equal(isRecognisedImage(bytes), true, label);
    assert.equal(extensionForMediaType(sniffMediaType(bytes)), extension, label);
  }

  const avi = riff('AVI ');
  assert.equal(isRecognisedImage(avi), true);
  assert.equal(sniffMediaType(avi), 'application/octet-stream');
  assert.equal(extensionForMediaType(sniffMediaType(avi)), '.bin');

  const emf = withPadding([0x01, 0x00, 0x00, 0x00]);
  assert.equal(isRecognisedImage(emf), false);
});

test('stores each asset once under assets/<sha256><ext> with a path relative to the output folder', async () => {
  const outputDir = await mkdtemp(join(tmpdir(), 'assets-test-'));
  try {
    const bytes = withPadding([0x89, 0x50, 0x4e, 0x47]);
    const sha = sha256Hex(bytes);

    const assetsDir = join(outputDir, 'assets');
    const expectedFiles = [`${sha}.png`];

    // The first store creates the file. The folder then holds exactly that one
    // file: the temporary name used while writing is gone.
    const first = await storeAsset(outputDir, bytes, 'image/png');
    assert.deepEqual(first, { sha256: sha, media_type: 'image/png', path: `assets/${sha}.png`, url: null });
    assert.deepEqual(await readdir(assetsDir), expectedFiles);

    // Storing the same bytes again, when the file already exists, still works,
    // gives the same reference, and leaves no temporary file either.
    const second = await storeAsset(outputDir, bytes, 'image/png');
    assert.deepEqual(second, first);
    assert.deepEqual(await readdir(assetsDir), expectedFiles);

    const stored = await readFile(join(outputDir, first.path as string));
    assert.deepEqual(new Uint8Array(stored), bytes);
  } finally {
    await rm(outputDir, { recursive: true, force: true });
  }
});
