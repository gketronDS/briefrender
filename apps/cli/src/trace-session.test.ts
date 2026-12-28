import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { TRACE_SESSION_FILE, traceSessionId } from './trace-session.ts';

const RANDOM_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const VALID_FILE = '{"session_id":"6f1c1f5e-0f0e-4f53-9d0c-0b7a1f6d2c11"}';

async function freshFolder(t: TestContext): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-session-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

test('a folder keeps its random session id, and another folder gets another one', async (t) => {
  const folder = await freshFolder(t);
  const sessionId = await traceSessionId(folder);

  assert.match(sessionId, RANDOM_UUID);
  assert.equal(await traceSessionId(folder), sessionId);
  assert.notEqual(await traceSessionId(await freshFolder(t)), sessionId);
  // Nothing else is in the file, and no temporary file is left.
  assert.deepEqual(JSON.parse(await readFile(join(folder, TRACE_SESSION_FILE), 'utf8')), { session_id: sessionId });
  assert.deepEqual(await readdir(folder), [TRACE_SESSION_FILE]);
});

for (const [name, content] of [
  ['empty', ''],
  ['not JSON', '{"session_id":'],
  ['another shape', '["6f1c1f5e-0f0e-4f53-9d0c-0b7a1f6d2c11"]'],
  ['text instead of an id', '{"session_id":"Secret deck title"}'],
  ['an id with text after it', '{"session_id":"6f1c1f5e-0f0e-4f53-9d0c-0b7a1f6d2c11 Secret"}'],
  // Version 1 is made from the time and the network card, so it says something about the person.
  ['an id that is not random', '{"session_id":"6f1c1f5e-0f0e-11ee-9d0c-0b7a1f6d2c11"}'],
  ['too large', `${VALID_FILE}${' '.repeat(10_000)}`],
] as const) {
  test(`a file that is damaged (${name}) gives a fresh id each time and is left alone`, async (t) => {
    const folder = await freshFolder(t);
    const path = join(folder, TRACE_SESSION_FILE);
    await writeFile(path, content);

    const first = await traceSessionId(folder);
    assert.match(first, RANDOM_UUID);
    assert.notEqual(await traceSessionId(folder), first);
    assert.equal(await readFile(path, 'utf8'), content);
  });
}

test('a link is neither read nor replaced nor written through', async (t) => {
  const folder = await freshFolder(t);
  const elsewhere = await freshFolder(t);
  const path = join(folder, TRACE_SESSION_FILE);
  const target = join(elsewhere, 'target.json');

  // First a link to nothing, then the same link with a usable file behind it.
  await symlink(target, path);
  assert.match(await traceSessionId(folder), RANDOM_UUID);
  assert.deepEqual(await readdir(elsewhere), []);
  await writeFile(target, VALID_FILE);
  assert.ok(!VALID_FILE.includes(await traceSessionId(folder)));
  assert.ok((await lstat(path)).isSymbolicLink());
  assert.equal(await readFile(target, 'utf8'), VALID_FILE);
});

test('a folder or a pipe in its place, or a folder that cannot be written, gives a fresh id', { timeout: 10_000 }, async (t) => {
  const withFolder = await freshFolder(t);
  await mkdir(join(withFolder, TRACE_SESSION_FILE));
  const withPipe = await freshFolder(t);
  execFileSync('mkfifo', [join(withPipe, TRACE_SESSION_FILE)]);
  const missing = join(await freshFolder(t), 'missing');

  for (const folder of [withFolder, withPipe, missing]) {
    assert.match(await traceSessionId(folder), RANDOM_UUID);
  }
});
