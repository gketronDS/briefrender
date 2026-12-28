import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { TestContext } from 'node:test';
import { withVoiceLock } from './voice-lock.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-voice-lock-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

const DELETE_IT = 'If no voice command is running in this folder, delete the file voice.lock there and run this again.';

async function refusalIn(folder: string): Promise<string> {
  const locked = await withVoiceLock(folder, async () => assert.fail('the work must not run'));
  return locked.ok ? assert.fail() : locked.message;
}

test('a second command is refused while the first one works, also after an error', async () => {
  const folder = await mkdtemp(join(scratch, 'job-'));
  const outer = await withVoiceLock(folder, async () => {
    assert.equal(await refusalIn(folder), `Another voice command (process ${process.pid}) is working in this folder. Nothing was sent. Wait for it to end. ${DELETE_IT}`);
    assert.deepStrictEqual(await readdir(folder), ['voice.lock'], 'the refused command leaves the lock');
    return 'ran';
  });
  assert.deepStrictEqual(outer, { ok: true, value: 'ran' });
  await assert.rejects(withVoiceLock(folder, async () => Promise.reject(new Error('broken'))), /broken/);
  assert.deepStrictEqual(await readdir(folder), []);
});

test('a lock that does not name a process is never taken over or shown', async () => {
  for (const content of ['', '0\n', '-1\n', '\u001b[31m1\n', '9'.repeat(1000)]) {
    const folder = await mkdtemp(join(scratch, 'job-'));
    await writeFile(join(folder, 'voice.lock'), content);
    assert.equal(await refusalIn(folder), `Another voice command seems to be working in this folder. Nothing was sent. ${DELETE_IT}`);
    assert.equal(await readFile(join(folder, 'voice.lock'), 'utf8'), content);
  }
  const folder = await mkdtemp(join(scratch, 'job-'));
  await mkdir(join(folder, 'voice.lock'));
  assert.match(await refusalIn(folder), /^Another voice command seems/);
});

test('a folder that cannot hold the lock is refused', async () => {
  assert.equal(await refusalIn(join(scratch, 'none')), 'Cannot create voice.lock in the job folder (ENOENT). Nothing was sent.');
});

// ── Real processes ───────────────────────────────────────────────────────────

// Takes the lock and says "held". With "finishes" it has a listener of its own, as a paid run
// has, and ends by itself 300 ms after the signal.
const childScript = join(scratch, 'child.mjs');
await writeFile(childScript, `
import { withVoiceLock } from ${JSON.stringify(new URL('./voice-lock.ts', import.meta.url).href)};
const [folder, mode, holder] = process.argv.slice(2);
await withVoiceLock(folder, () => new Promise((resolve) => {
  const keepAlive = setInterval(() => {}, 1000);
  if (mode === 'finishes') {
    process.on('SIGINT', () => {
      process.stdout.write('heard');
      setTimeout(() => { clearInterval(keepAlive); resolve(); }, 300);
    });
  }
  process.stdout.write('held');
}), holder);
`);

async function startHolder(t: TestContext, folder: string, mode: string, holder = 'voice'): Promise<ChildProcess> {
  const child = spawn(process.execPath, [childScript, folder, mode, holder], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill('SIGKILL'));
  await once(child.stdout as NodeJS.ReadableStream, 'data');
  return child;
}

test('a lock left by a killed process says what to do, and stays', { timeout: 60_000 }, async (t) => {
  const folder = await mkdtemp(join(scratch, 'job-'));
  const child = await startHolder(t, folder, 'waits');
  child.kill('SIGKILL');
  await once(child, 'exit');
  assert.equal(
    await refusalIn(folder),
    `An earlier voice command (process ${child.pid}, no longer running on this computer) was stopped before it finished. Nothing was sent now, but its last request may have been billed; voice-cost.json lists what it sent. ${DELETE_IT}`,
  );
  assert.deepStrictEqual(await readdir(folder), ['voice.lock']);
});

test('a lock that a change of a recording holds, or left behind, says so and nothing of a bill', { timeout: 60_000 }, async (t) => {
  const folder = await mkdtemp(join(scratch, 'job-'));
  const deleteIt = 'If no voice command and no script editor is working in this folder, delete the file voice.lock there and try again.';
  const child = await startHolder(t, folder, 'waits', 'recordings');
  assert.equal(await refusalIn(folder), `The script editor (process ${child.pid}) is changing a recording in this folder. Nothing was sent. Wait for it to end. ${deleteIt}`);
  child.kill('SIGKILL');
  await once(child, 'exit');
  assert.equal(
    await refusalIn(folder),
    `The script editor (process ${child.pid}, no longer running on this computer) was stopped while it changed a recording. It had sent nothing, and nothing was sent now. ${deleteIt}`,
  );
});

test('Ctrl-C removes the lock at once, or when the run that is still ending has ended', { timeout: 60_000 }, async (t) => {
  const folder = await mkdtemp(join(scratch, 'job-'));
  const plain = await startHolder(t, folder, 'waits');
  plain.kill('SIGINT');
  assert.deepStrictEqual(await once(plain, 'exit'), [null, 'SIGINT']);
  assert.deepStrictEqual(await readdir(folder), []);

  const finishing = await startHolder(t, folder, 'finishes');
  const ended = once(finishing, 'exit');
  finishing.kill('SIGINT');
  await once(finishing.stdout as NodeJS.ReadableStream, 'data');
  assert.match(await refusalIn(folder), /^Another voice command \(process/);
  assert.deepStrictEqual(await ended, [0, null]);
  assert.deepStrictEqual(await readdir(folder), []);
});
