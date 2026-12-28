import assert from 'node:assert/strict';
import { mkdtemp, open, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { objectKey } from '../ports.ts';
import { testObjectStoreContract } from '../testing/object-store-contract.ts';
import { openFolderObjectStore } from './folder-object-store.ts';

testObjectStoreContract((emptyFolder) => ({
  store: openFolderObjectStore(emptyFolder),
  damage: async (object) => {
    const file = await open(join(emptyFolder, object.key), 'r+');
    await file.write(Buffer.from([0, 1, 2, 3]), 0, 4, 100);
    await file.close();
  },
}));

const HASH_OF_ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

test('a relative root folder is refused', () => {
  assert.throws(() => openFolderObjectStore('objects'), { code: 'storage_failed', message: /absolute/ });
});

test('a key that leads elsewhere is refused, and a refused file leaves nothing in the store', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-objects-'));
  try {
    const store = openFolderObjectStore(join(folder, 'store'));
    const sourcePath = join(folder, 'source');
    await writeFile(sourcePath, 'abc');
    const object = { key: objectKey('w1', HASH_OF_ABC), sha256: HASH_OF_ABC, sizeBytes: 3, mediaType: 'text/plain' };
    for (const key of ['../outside', `workspaces/../../x/objects/${HASH_OF_ABC}`, objectKey('w1', 'f'.repeat(64))]) {
      await assert.rejects(store.putFile({ ...object, key }, sourcePath), { code: 'storage_failed' });
    }
    assert.deepEqual(await readdir(folder), ['source']);
    await assert.rejects(store.putFile({ ...object, sizeBytes: 2 }, sourcePath), { code: 'content_mismatch' });
    assert.deepEqual(await readdir(join(folder, 'store/workspaces/w1/objects')), []);
  } finally {
    await rm(folder, { recursive: true });
  }
});

test('a store that cannot be looked into does not speak of copying', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-objects-'));
  try {
    await writeFile(join(folder, 'workspaces'), 'a file in the place of a folder');
    const object = { key: objectKey('w1', HASH_OF_ABC), sha256: HASH_OF_ABC, sizeBytes: 3, mediaType: 'text/plain' };
    await assert.rejects(openFolderObjectStore(folder).has(object), {
      code: 'storage_failed', message: 'It could not be found out whether the file is stored (ENOTDIR).',
    });
  } finally {
    await rm(folder, { recursive: true });
  }
});

test('a file with the longest name that a disk takes is copied out', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-objects-'));
  try {
    const store = openFolderObjectStore(join(folder, 'store'));
    const sourcePath = join(folder, 'source');
    await writeFile(sourcePath, 'abc');
    const object = { key: objectKey('w1', HASH_OF_ABC), sha256: HASH_OF_ABC, sizeBytes: 3, mediaType: 'audio/wav' };
    await store.putFile(object, sourcePath);
    const longestName = `${'a'.repeat(251)}.wav`;
    await store.getFile(object, join(folder, 'copies', longestName));
    assert.deepEqual(await readdir(join(folder, 'copies')), [longestName]);
  } finally {
    await rm(folder, { recursive: true });
  }
});
