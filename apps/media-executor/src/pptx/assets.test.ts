import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { OutputLinkError } from '../errors.ts';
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

// Gives the test an output folder with an empty assets folder in it, and a folder next to it
// that stands for the rest of the disk.
async function withOutputFolder(run: (outputDir: string, outsideDir: string) => Promise<void>): Promise<void> {
  const tempDir = await mkdtemp(join(tmpdir(), 'assets-test-'));
  const outputDir = join(tempDir, 'output');
  const outsideDir = join(tempDir, 'outside');
  try {
    await mkdir(join(outputDir, 'assets'), { recursive: true });
    await mkdir(outsideDir);
    await run(outputDir, outsideDir);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

test('replaces a stored file whose bytes are no longer the ones its name promises', async () => {
  const bytes = withPadding([0x89, 0x50, 0x4e, 0x47]);
  const oneByteLonger = new Uint8Array([...bytes, 1]);
  const damagedContents: [string, Uint8Array][] = [
    ['one byte longer', oneByteLonger],
    ['emptied', new Uint8Array()],
  ];
  for (const [label, damaged] of damagedContents) {
    await withOutputFolder(async (outputDir) => {
      const fileName = `${sha256Hex(bytes)}.png`;
      const filePath = join(outputDir, 'assets', fileName);
      await writeFile(filePath, damaged);

      await storeAsset(outputDir, bytes, 'image/png');

      assert.deepEqual(new Uint8Array(await readFile(filePath)), bytes, label);
      assert.deepEqual(await readdir(join(outputDir, 'assets')), [fileName], label);
    });
  }
});

test('replaces a link that has the name of a stored file, and leaves the file it leads to alone', async () => {
  await withOutputFolder(async (outputDir, outsideDir) => {
    const bytes = withPadding([0x89, 0x50, 0x4e, 0x47]);
    const filePath = join(outputDir, 'assets', `${sha256Hex(bytes)}.png`);
    const outsidePath = join(outsideDir, 'other.txt');
    await writeFile(outsidePath, 'not ours');
    await symlink(outsidePath, filePath);

    await storeAsset(outputDir, bytes, 'image/png');

    assert.equal((await lstat(filePath)).isFile(), true);
    assert.deepEqual(new Uint8Array(await readFile(filePath)), bytes);
    assert.equal(await readFile(outsidePath, 'utf8'), 'not ours');
  });
});

test('writes nothing when the assets folder is a link that leads out of the output folder', async () => {
  await withOutputFolder(async (outputDir, outsideDir) => {
    const assetsDir = join(outputDir, 'assets');
    await rm(assetsDir, { recursive: true });
    await symlink(outsideDir, assetsDir);

    const bytes = withPadding([0x89, 0x50, 0x4e, 0x47]);
    await assert.rejects(storeAsset(outputDir, bytes, 'image/png'), OutputLinkError);

    assert.deepEqual(await readdir(outsideDir), []);
  });
});

test('follows an assets link that stays inside the output folder', async () => {
  await withOutputFolder(async (outputDir) => {
    const assetsDir = join(outputDir, 'assets');
    const picturesDir = join(outputDir, 'pictures');
    await rm(assetsDir, { recursive: true });
    await mkdir(picturesDir);
    await symlink('pictures', assetsDir);

    const bytes = withPadding([0x89, 0x50, 0x4e, 0x47]);
    await storeAsset(outputDir, bytes, 'image/png');

    assert.deepEqual(await readdir(picturesDir), [`${sha256Hex(bytes)}.png`]);
  });
});
