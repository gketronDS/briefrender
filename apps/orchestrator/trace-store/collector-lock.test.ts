// The lock between real processes: only there does "its process has ended" mean anything.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { openCollectorState } from './collector-state.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-collector-lock-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

// Says 'inside' while it holds the lock, for as long as the second argument says. The folder
// 'inside' can be made only once, so two holders at the same time are found out.
const script = join(scratch, 'holder.mjs');
await writeFile(script, `
import { mkdirSync, rmdirSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { openCollectorState } from ${JSON.stringify(new URL('./collector-state.ts', import.meta.url).href)};
const [folder, holdMs] = process.argv.slice(2);
const marker = folder + '/inside';
try {
  await openCollectorState(folder, 'store', 'server').whileLocked(async () => {
    mkdirSync(marker);
    console.log('inside');
    await wait(Number(holdMs));
    rmdirSync(marker);
  });
} catch (error) {
  console.log(error.constructor.name);
}
`);

function startHolder(folder: string, holdMs: number): { child: ChildProcess; firstWord: Promise<string>; errors: () => string } {
  const child = spawn(process.execPath, [script, folder, String(holdMs)], { stdio: ['ignore', 'pipe', 'pipe'] });
  after(() => child.kill('SIGKILL'));
  let errors = '';
  child.stderr.setEncoding('utf8').on('data', (text: string) => (errors += text));
  const firstWord = once(child.stdout.setEncoding('utf8'), 'data').then(([text]) => String(text).trim());
  return { child, firstWord, errors: () => errors };
}

const tryLock = (folder: string) => openCollectorState(folder, 'store', 'server').whileLocked(async () => 'inside');

test('a lock is respected while its process lives, and is free the moment that process is killed', { timeout: 60_000 }, async () => {
  const folder = await mkdtemp(join(scratch, 'case-'));
  const holder = startHolder(folder, 60_000);
  assert.equal(await holder.firstWord, 'inside');
  const [lockName = ''] = (await readdir(folder)).filter((name) => name.endsWith('.lock'));
  await assert.rejects(tryLock(folder), {
    message: `Another collector on this computer is loading these traces into this server, and holds ${join(folder, lockName)}. End it first, or let it do the work.`,
  });

  // As after a power loss: the program gets no chance to tidy up.
  holder.child.kill('SIGKILL');
  await once(holder.child, 'exit');
  assert.equal(await tryLock(folder), 'inside');
  assert.equal(holder.errors(), '');
});

test('of many collectors that find a leftover lock at once, one works at a time', { timeout: 60_000 }, async () => {
  const folder = await mkdtemp(join(scratch, 'case-'));
  const dead = startHolder(folder, 60_000);
  await dead.firstWord;
  dead.child.kill('SIGKILL');
  await once(dead.child, 'exit');
  await rm(join(folder, 'inside'), { recursive: true });

  const words = await Promise.all(Array.from({ length: 6 }, () => startHolder(folder, 60_000).firstWord));
  assert.deepEqual(words.sort(), [...Array(5).fill('CollectorStateError'), 'inside']);
});

test('a lock that cannot be used is a sentence that names the file', async () => {
  const folder = await mkdtemp(join(scratch, 'case-'));
  await tryLock(folder);
  const lockPath = join(folder, (await readdir(folder)).find((name) => name.endsWith('.lock'))!);
  await writeFile(lockPath, '1234\n'.repeat(300));
  const sentence = `Cannot lock the list of loaded traces with ${lockPath}. Delete that file if no collector is running, and make sure that you may write in its folder.`;
  await assert.rejects(tryLock(folder), { message: sentence });
  await rm(lockPath);
  await mkdir(lockPath);
  await assert.rejects(tryLock(folder), { message: sentence });
});
