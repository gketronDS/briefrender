import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { limitAwakeTime } from './awake-limit.ts';
import { startPage } from './page-process.ts';

// Nothing in this process runs meanwhile, neither timers nor output, as while a Mac sleeps.
function sleepLikeAMac(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

test('time asleep does not count towards a limit; time awake does', async () => {
  let isOver = false;
  limitAwakeTime(400, () => (isOver = true), 20);
  sleepLikeAMac(600);
  await wait(60);
  assert.equal(isOver, false);
  await wait(800);
  assert.equal(isOver, true);
});

test('an address that was printed during sleep wins over the time limit', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender try '));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await mkdir(join(folder, 'apps/cli/src'), { recursive: true });
  const code = "console.log('http://127.0.0.1:4180/'); setInterval(() => {}, 1000);";
  await writeFile(join(folder, 'apps/cli/src/main.ts'), code);
  const ignore = () => {};
  const starting = startPage({ folder, command: ['apps/cli/src/main.ts'], variables: {}, port: 4180, stop: new AbortController().signal, say: ignore, onOutput: ignore, onUnexpectedEnd: ignore, startLimitMs: 500 });
  // The limit is a single tick of the clock here, so it is over at the moment of waking.
  sleepLikeAMac(2_000);
  const started = await starting;
  assert.equal(started.ok, true);
  if (started.ok) await started.page.end();
});
