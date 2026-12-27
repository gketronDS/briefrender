import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import type { ObjectStore, StoredObject } from '../../../packages/server/src/ports.ts';
import { writeOriginalInto } from './original-in-folder.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-original-'));
after(() => rm(scratch, { recursive: true, force: true }));

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(scratch, 'job-'));
  await writeFile(join(folder, 'deck.json'), 'the deck');
  await writeFile(join(folder, 'notes.txt'), 'the notes');
});

const objects = { getFile: (_object: StoredObject, path: string) => writeFile(path, 'slides') } as ObjectStore;
const write = (fileName: string) => writeOriginalInto(objects, { fileName, object: {} as StoredObject }, folder);

test('the original gets the name it was kept under', async () => {
  assert.equal(await write('Résumé, final (2).pptx'), 'Résumé, final (2).pptx');
  assert.equal(await readFile(join(folder, 'Résumé, final (2).pptx'), 'utf8'), 'slides');
  assert.deepEqual((await readdir(folder)).length, 3);
});

test('a name that a file of the project has or may get, a path and a name that is too long are not used', async () => {
  const names = ['deck.json', 'Deck.JSON', 'notes.txt', 'plan.json', 'project.json', 'plan.json.lock', 'assets', 'voice', 'video.mp4', '../outside.pptx', '..', 'é'.repeat(200)];
  for (const name of names) {
    assert.equal(await write(name), 'original.pptx', name);
    assert.equal(await readFile(join(folder, 'original.pptx'), 'utf8'), 'slides');
    assert.deepEqual((await readdir(folder)).toSorted(), ['deck.json', 'notes.txt', 'original.pptx'], name);
  }
  assert.equal(await readFile(join(folder, 'deck.json'), 'utf8'), 'the deck');
  assert.equal(await readFile(join(folder, 'notes.txt'), 'utf8'), 'the notes');
});
