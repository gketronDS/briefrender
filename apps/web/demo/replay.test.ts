import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadReplay } from './replay.ts';

test('the ordinary scene can start without batch artifacts', async () => {
  assert.equal(await loadReplay([]), null);
});

test('replay requires both artifacts and rejects a substitute before reading it as a request', async () => {
  const fixture = fileURLToPath(new URL('./fixtures/example-scene.json', import.meta.url));
  await assert.rejects(loadReplay([fixture]), /requires both/);
  await assert.rejects(loadReplay([fixture, fixture]), /differs from the reviewed batch artifact/);
});
