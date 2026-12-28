import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runUpkeep } from './run-upkeep.ts';

test('a step is repeated until the worker stops, and one that fails stops nothing', async () => {
  const stop = new AbortController();
  const lines: string[] = [];
  let failures = 0;
  let steps = 0;
  const failing = { name: 'Broken', step: async () => { failures += 1; throw new TypeError('a customer\'s words'); } };
  const working = {
    name: 'Working',
    step: async () => {
      steps += 1;
      if (steps >= 3 && failures >= 2) stop.abort();
      return { waitMs: 1 };
    },
  };
  await runUpkeep([failing, working], { stop: stop.signal, log: (line) => lines.push(line), retryMs: 1 });
  assert.ok(steps >= 3 && failures >= 2);
  assert.equal(lines[0], 'Broken went wrong (TypeError). Trying again later.');
});

test('a long wait ends when the worker stops', { timeout: 5_000 }, async () => {
  const stop = new AbortController();
  const task = { name: 'Daily', step: async () => { setImmediate(() => stop.abort()); return { waitMs: 24 * 60 * 60_000 }; } };
  await runUpkeep([task], { stop: stop.signal, log: () => {} });
});
