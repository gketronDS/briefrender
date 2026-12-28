import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { TestContext } from 'node:test';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { planFingerprint } from '../../orchestrator/director/plan-fingerprint.ts';
import { readInputDeck, readReferenceRun } from '../../orchestrator/director/testing/reference-runs.ts';
import { withPlanLock } from './plan-lock.ts';

// Everything awaited at the top comes before the first test: once the registered tests are done,
// `after` removes the folder, even if the file is still waiting to register more.
const startPlan = parseVideoPlan((await readReferenceRun('basic-shapes', 'standard')).video_plan);
const folder = await mkdtemp(join(tmpdir(), 'briefrender-plan-lock-test-'));
after(() => rm(folder, { recursive: true, force: true }));
const lockPath = join(folder, 'plan.json.lock');
const planPath = join(folder, 'plan.json');

test('while one command holds the plan, another is refused in one sentence', async () => {
  const outer = await withPlanLock(folder, async () => {
    const inner = await withPlanLock(folder, async () => 'ran');
    const message = `Another command is changing plan.json (${lockPath} exists); wait for it to end, or delete that file if no command is running.`;
    assert.deepEqual(inner, { ok: false, issue: { code: 'plan_locked', message } });
    assert.deepEqual(await readdir(folder), ['plan.json.lock'], 'the refused command leaves the lock');
    return 'ran';
  });
  assert.deepEqual(outer, { ok: true, value: 'ran' });
  assert.deepEqual(await readdir(folder), []);
});

test('the lock is removed when the work throws', async () => {
  await assert.rejects(withPlanLock(folder, async () => Promise.reject(new Error('broken'))), /broken/);
  assert.deepEqual(await readdir(folder), []);
});

test('a folder that cannot hold the lock is refused', async () => {
  const missing = join(folder, 'none');
  const locked = await withPlanLock(missing, async () => 'ran');
  assert.deepEqual(locked, { ok: false, issue: { code: 'plan_not_lockable', message: `Cannot lock plan.json: ${join(missing, 'plan.json.lock')} (ENOENT)` } });
});

test('a lock that cannot be written, as on a full disk, is not left behind', async (t) => {
  // The file is created and then the write into it fails.
  t.mock.method(fs, 'writeFileSync', (target: string | number) => {
    if (typeof target === 'string') {
      fs.closeSync(fs.openSync(target, 'wx'));
    }
    throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const locked = await withPlanLock(folder, async () => 'ran');
  assert.deepEqual(locked, { ok: false, issue: { code: 'plan_not_lockable', message: `Cannot lock plan.json: ${lockPath} (ENOSPC)` } });
  assert.deepEqual(await readdir(folder), []);
});

test('an empty lock, or one that is no file, says what to do and is not removed', async () => {
  const message = `Cannot lock plan.json: ${lockPath} exists but is not a complete lock file, perhaps from a command that ran on a full disk; delete it if no command is running, then run again.`;
  const makers = [() => writeFile(lockPath, ''), () => mkdir(lockPath)];
  for (const makeLock of makers) {
    await makeLock();
    const locked = await withPlanLock(folder, async () => 'ran');
    assert.deepEqual(locked, { ok: false, issue: { code: 'plan_locked', message } });
    assert.deepEqual(await readdir(folder), ['plan.json.lock']);
    await rm(lockPath, { recursive: true });
  }
});

test('a lock that another command is just creating is reported as a running command', async () => {
  const message = `Another command is changing plan.json (${lockPath} exists); wait for it to end, or delete that file if no command is running.`;
  // The other command has created the file but not yet written into it.
  const nextSteps = [() => fs.writeFileSync(lockPath, '1234\n'), () => fs.rmSync(lockPath)];
  for (const nextStep of nextSteps) {
    fs.writeFileSync(lockPath, '');
    // The call looks at the file before it returns its promise, so it always sees it empty. The
    // next step follows without an await, so it always comes before a second look.
    const refusal = withPlanLock(folder, async () => 'ran');
    nextStep();
    assert.deepEqual(await refusal, { ok: false, issue: { code: 'plan_locked', message } });
    await rm(lockPath, { force: true });
  }
});

// ── Real processes ───────────────────────────────────────────────────────────

// Says "ready", waits for a line, then edits. With "hold" it waits again in the middle of the
// edit, for another line.
const childScript = join(folder, 'child.mjs');
const childSource = `
import { once } from 'node:events';
import { runEditCommand } from ${JSON.stringify(new URL('./edit-command.ts', import.meta.url).href)};
const [folder, ops, mode] = process.argv.slice(2);
const beforeReplace = async () => { if (mode === 'hold') { process.stdout.write('holding'); await once(process.stdin, 'data'); } };
process.stdout.write('ready');
await once(process.stdin, 'data');
process.exitCode = await runEditCommand([folder, '--ops', ops], { stdout: process.stderr, stderr: process.stderr }, { beforeReplace });
process.stdin.destroy();
`;

// The child is killed when its test ends: one left waiting would keep a failed test run alive.
async function startEdit(t: TestContext, jobFolder: string, opsPath: string, mode: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, [childScript, jobFolder, opsPath, mode], { stdio: ['pipe', 'pipe', 'ignore'] });
  t.after(() => child.kill('SIGKILL'));
  await once(child.stdout as NodeJS.ReadableStream, 'data');
  return child;
}

async function writeJob(): Promise<string[]> {
  await writeFile(childScript, childSource);
  await writeFile(join(folder, 'deck.json'), JSON.stringify(await readInputDeck('basic-shapes')));
  await writeFile(planPath, JSON.stringify(startPlan));
  const outlines = ['first', 'second'];
  for (const outline of outlines) {
    const ops = [{ op: 'replace', path: '/outline', value: outline }];
    await writeFile(join(folder, `${outline}.json`), JSON.stringify({ base_revision: 0, base_fingerprint: planFingerprint(startPlan), ops }));
  }
  return outlines;
}

test('of two processes editing the same revision at once, exactly one succeeds and its edit is kept', { timeout: 120_000 }, async (t) => {
  const outlines = await writeJob();
  for (let round = 0; round < 15; round += 1) {
    await writeFile(planPath, JSON.stringify(startPlan));
    const children = await Promise.all(outlines.map((outline) => startEdit(t, folder, join(folder, `${outline}.json`), 'go')));
    const exits = children.map((child) => once(child, 'exit'));
    children.forEach((child) => child.stdin?.write('go\n'));
    const exitCodes = (await Promise.all(exits)).map(([exitCode]) => exitCode as number);
    assert.deepEqual([...exitCodes].sort(), [0, 1], `round ${round}`);
    const plan = JSON.parse(await readFile(planPath, 'utf8'));
    assert.equal(plan.outline, outlines[exitCodes.indexOf(0)], `round ${round}`);
  }
  assert.ok(!(await readdir(folder)).includes('plan.json.lock'));
});

test('an edit in another process is refused while the first one is under way', { timeout: 60_000 }, async (t) => {
  await writeJob();
  // The first edit has read the plan and stops just before it replaces it.
  const first = await startEdit(t, folder, join(folder, 'first.json'), 'hold');
  first.stdin?.write('go\n');
  await once(first.stdout as NodeJS.ReadableStream, 'data');

  const second = await startEdit(t, folder, join(folder, 'second.json'), 'go');
  second.stdin?.write('go\n');
  assert.deepEqual(await once(second, 'exit'), [1, null]);

  first.stdin?.write('go on\n');
  assert.deepEqual(await once(first, 'exit'), [0, null]);
  assert.equal(JSON.parse(await readFile(planPath, 'utf8')).outline, 'first');
});

test('an edit ended by a signal removes its lock and leaves the plan', { timeout: 60_000 }, async (t) => {
  await writeJob();
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    const child = await startEdit(t, folder, join(folder, 'first.json'), 'hold');
    child.stdin?.write('go\n');
    await once(child.stdout as NodeJS.ReadableStream, 'data');
    assert.ok((await readdir(folder)).includes('plan.json.lock'));
    child.kill(signal);
    assert.deepEqual(await once(child, 'exit'), [null, signal]);
    assert.ok(!(await readdir(folder)).includes('plan.json.lock'), signal);
    assert.equal(await readFile(planPath, 'utf8'), JSON.stringify(startPlan));
  }
});

test('a process that holds two locks ends on a signal and removes both', { timeout: 60_000 }, async (t) => {
  const script = join(folder, 'two-locks.ts');
  await writeFile(
    script,
    `import { withPlanLock } from ${JSON.stringify(new URL('./plan-lock.ts', import.meta.url).href)};
const hold = () => new Promise(() => { setInterval(() => {}, 1_000); });
void withPlanLock(process.argv[2], hold, 'plan.json');
void withPlanLock(process.argv[2], hold, 'story.json');
setTimeout(() => process.stdout.write('holding'), 100);
`,
  );
  const child = spawn(process.execPath, [script, folder], { stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => child.kill('SIGKILL'));
  await once(child.stdout as NodeJS.ReadableStream, 'data');
  assert.equal((await readdir(folder)).filter((name) => name.endsWith('.lock')).length, 2);
  child.kill('SIGTERM');
  assert.deepEqual(await once(child, 'exit'), [null, 'SIGTERM']);
  assert.deepEqual((await readdir(folder)).filter((name) => name.endsWith('.lock')), []);
});
