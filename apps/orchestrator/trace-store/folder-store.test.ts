import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createFolderStore } from './folder-store.ts';
import { TraceStoreError, isTraceFileName, newTraceFileName } from './trace-store.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-folder-store-test-'));
after(() => rm(scratch, { recursive: true, force: true }));
const newFolder = () => mkdtemp(join(scratch, 'store-'));

const NAME = newTraceFileName(new Date('2026-01-02T03:04:05.678Z'));
const BYTES = new TextEncoder().encode('{"a":1}');

test('a name sorts by its UTC time and is different every time', () => {
  assert.match(NAME, /^20260102T030405678Z-[0-9a-f-]{36}\.json$/);
  assert.notEqual(newTraceFileName(new Date(0)), newTraceFileName(new Date(0)));
  const later = newTraceFileName(new Date('2026-01-02T03:04:05.679Z'));
  assert.ok(NAME < later);
  assert.ok(isTraceFileName(NAME));
  for (const name of ['', '.', '..', `../${NAME}`, `${NAME}\n`, `a/${NAME}`, NAME.toUpperCase(), '__proto__', NAME.replace('.json', '.txt')]) {
    assert.equal(isTraceFileName(name), false, name);
  }
});

test('a file that is put is listed and read back unchanged, in a folder made for it', async () => {
  const folder = join(await newFolder(), 'new', 'traces');
  const store = createFolderStore(folder);
  await store.put(NAME, BYTES);
  assert.deepEqual(await readdir(folder), [NAME], 'no temporary file is left');
  assert.deepEqual(await store.list(), [NAME]);
  const content = await store.get(NAME, BYTES.length);
  assert.ok(content.kind === 'bytes');
  assert.deepEqual(Buffer.from(content.bytes), Buffer.from(BYTES));
});

test('the list leaves out folders and unfinished files, and shows every other name', async () => {
  const folder = await newFolder();
  await mkdir(join(folder, 'folder'));
  await writeFile(join(folder, `${NAME}.0123456789ab.tmp`), 'half');
  await writeFile(join(folder, 'notes.txt'), '');
  assert.deepEqual(await createFolderStore(folder).list(), ['notes.txt']);
});

test('a file over the limit, a link and a missing file are told apart, and nothing outside is read', async () => {
  const folder = await newFolder();
  const store = createFolderStore(folder);
  await store.put(NAME, BYTES);
  assert.deepEqual(await store.get(NAME, BYTES.length - 1), { kind: 'too-large' });

  const outside = join(await newFolder(), 'private.json');
  await writeFile(outside, 'private');
  const linkName = newTraceFileName(new Date());
  await symlink(outside, join(folder, linkName));
  assert.deepEqual(await store.get(linkName, 100), { kind: 'not-a-file' });
  assert.deepEqual(await store.get(newTraceFileName(new Date()), 100), { kind: 'missing' });

  await store.put(linkName, BYTES);
  assert.equal(await readFile(outside, 'utf8'), 'private', 'the link was replaced, not followed');
  assert.ok((await lstat(join(folder, linkName))).isFile());
});

test('a name that is no trace name is neither read nor written', async () => {
  const store = createFolderStore(await newFolder());
  await assert.rejects(store.put('../escape.json', BYTES), /Not the name/);
  await assert.rejects(store.get('../escape.json', 10), /Not the name/);
});

test('a folder that is not there is one plain sentence', async () => {
  const folder = join(scratch, 'none');
  await assert.rejects(createFolderStore(folder).list(), (error) => {
    assert.ok(error instanceof TraceStoreError);
    assert.equal(error.kind, 'unavailable');
    assert.equal(error.message, `Cannot read the trace folder ${folder} (ENOENT).`);
    return true;
  });
});
