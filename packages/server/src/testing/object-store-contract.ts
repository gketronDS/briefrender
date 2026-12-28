// The tests every ObjectStore must pass. A store's own test file calls this once.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { access, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { objectKey } from '../ports.ts';
import type { ObjectStore, StoredObject } from '../ports.ts';

const WORKSPACE = '00000000-0000-4000-8000-000000000001';

export interface StoreUnderTest {
  store: ObjectStore;
  // Changes one stored byte behind the store's back.
  damage(object: StoredObject): Promise<void>;
}

export function testObjectStoreContract(openStore: (emptyFolder: string) => StoreUnderTest): void {
  let folder: string;
  let subject: StoreUnderTest;
  let sourcePath: string;
  let destinationPath: string;
  let object: StoredObject;
  // Bigger than one read of a stream, so the file really travels in pieces.
  const bytes = randomBytes(300_000);

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'briefrender-objects-'));
    subject = openStore(join(folder, 'store'));
    sourcePath = join(folder, 'source.png');
    destinationPath = join(folder, 'destination.png');
    await writeFile(sourcePath, bytes);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    object = { key: objectKey(WORKSPACE, sha256), sha256, sizeBytes: bytes.length, mediaType: 'image/png' };
  });
  afterEach(() => rm(folder, { recursive: true }));

  async function assertComesBack(): Promise<void> {
    await subject.store.getFile(object, destinationPath);
    assert.ok(bytes.equals(await readFile(destinationPath)));
  }

  async function assertNothingWasWritten(): Promise<void> {
    await assert.rejects(access(destinationPath), { code: 'ENOENT' });
    const leftovers = (await readdir(folder)).filter((name) => name !== 'source.png' && name !== 'store');
    assert.deepEqual(leftovers, []);
  }

  test('a file comes back byte for byte', async () => {
    assert.equal(await subject.store.has(object), false);
    await subject.store.putFile(object, sourcePath);
    assert.equal(await subject.store.has(object), true);
    await assertComesBack();
  });

  test('storing the same file twice is fine', async () => {
    await subject.store.putFile(object, sourcePath);
    await subject.store.putFile(object, sourcePath);
    await assertComesBack();
  });

  test('two at once store one good file', async () => {
    await Promise.all([subject.store.putFile(object, sourcePath), subject.store.putFile(object, sourcePath)]);
    await assertComesBack();
  });

  test('a file that changed after hashing is refused', async () => {
    const changed = Buffer.from(bytes);
    changed[0] ^= 1;
    for (const newBytes of [changed, bytes.subarray(1), Buffer.concat([bytes, bytes])]) {
      await writeFile(sourcePath, newBytes);
      await assert.rejects(subject.store.putFile(object, sourcePath), { code: 'content_mismatch' });
      assert.equal(await subject.store.has(object), false);
    }
  });

  test('a damaged object is refused', async () => {
    await subject.store.putFile(object, sourcePath);
    await subject.damage(object);
    await assert.rejects(subject.store.getFile(object, destinationPath), { code: 'object_damaged' });
    await assertNothingWasWritten();
  });

  test('a missing object is refused', async () => {
    await assert.rejects(subject.store.getFile(object, destinationPath), { code: 'object_missing' });
    await assertNothingWasWritten();
  });

  test('checking a file finds out whether it is intact, damaged or missing', async () => {
    await assert.rejects(subject.store.checkFile(object), { code: 'object_missing' });
    await subject.store.putFile(object, sourcePath);
    await subject.store.checkFile(object);
    await subject.damage(object);
    // It still has the right size, so `has` cannot tell.
    assert.equal(await subject.store.has(object), true);
    await assert.rejects(subject.store.checkFile(object), { code: 'object_damaged' });
    await assertNothingWasWritten();
  });
}
