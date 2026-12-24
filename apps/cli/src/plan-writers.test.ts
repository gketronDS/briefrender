// `edit`, `check` and `plan` all write plan.json. These tests run them against each other: only
// one may work on the file at a time, the others are refused in one sentence, and the lock file
// is gone however a command ends. No request leaves this machine: every fetch here is a fake.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { readInputDeck, readReferenceRun } from '../../orchestrator/director/testing/reference-runs.ts';
import { runCheckCommand } from './check-command.ts';
import type { CliIo } from './cli.ts';
import { runEditCommand } from './edit-command.ts';
import { runPlanCommand } from './plan-command.ts';
import { planLockPath, withPlanLock } from './plan-lock.ts';

const KEY_ENV = { ANTHROPIC_API_KEY: 'test-key-not-real' };
const startPlan = (await readReferenceRun('charts', 'standard')).video_plan as Record<string, unknown>;
const startPlanText = JSON.stringify(startPlan);

// A job folder with a deck, its plan, and an ops file that changes the plan's outline.
async function writeJob(t: TestContext): Promise<{ folder: string; opsPath: string }> {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-plan-writers-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, 'deck.json'), JSON.stringify(await readInputDeck('charts')));
  await writeFile(join(folder, 'plan.json'), startPlanText);
  const opsPath = join(folder, 'ops.json');
  const ops = [{ op: 'replace', path: '/outline', value: 'edited' }];
  await writeFile(opsPath, JSON.stringify({ base_revision: startPlan.revision ?? 0, ops }));
  return { folder, opsPath };
}

// `onPrint` runs at each write to stdout, while the command is at work.
function captureIo(onPrint: (text: string) => void = () => {}) {
  const captured = { stdout: '', stderr: '' };
  const io: CliIo = {
    stdout: {
      write: (text: string) => {
        captured.stdout += text;
        onPrint(text);
      },
    },
    stderr: { write: (text: string) => (captured.stderr += text) },
  };
  return { io, captured };
}

function lockedMessage(folder: string): string {
  return `Another command is changing plan.json (${planLockPath(folder)} exists); wait for it to end, or delete that file if no command is running.\n`;
}

// A fetch that counts its calls and answers each with a server error that is not retried.
function failingFetch() {
  const calls = { count: 0 };
  const fetchFunction = async (): Promise<Response> => {
    calls.count += 1;
    return new Response('{}', { status: 400 });
  };
  return { calls, fetch: fetchFunction as typeof fetch };
}

async function previewDigest(folder: string): Promise<string> {
  const { io, captured } = captureIo();
  assert.equal(await runPlanCommand(['plan', folder, '--preview'], io, { env: {}, fetch: failingFetch().fetch }), 0);
  const digest = /^Digest: (\w+)$/m.exec(captured.stdout)?.[1];
  assert.ok(digest !== undefined, captured.stdout);
  return digest;
}

// ── While another command holds the plan ─────────────────────────────────────

test('check is refused in one sentence while another command holds the plan', async (t) => {
  const { folder } = await writeJob(t);
  await withPlanLock(folder, async () => {
    const { io, captured } = captureIo();
    assert.equal(await runCheckCommand([folder], io), 1);
    assert.deepEqual(captured, { stdout: '', stderr: lockedMessage(folder) });
    assert.ok(existsSync(planLockPath(folder)), 'the refused command leaves the lock');
  });
  assert.equal(await readFile(join(folder, 'plan.json'), 'utf8'), startPlanText);
});

test('plan is refused while another command holds the plan, before it sends or writes anything', async (t) => {
  const { folder } = await writeJob(t);
  const digest = await previewDigest(folder);
  const filesBefore = await readdir(folder);
  for (const mode of [['--stand-in'], ['--confirm-cost', digest]]) {
    await withPlanLock(folder, async () => {
      const { calls, fetch } = failingFetch();
      const { io, captured } = captureIo();
      assert.equal(await runPlanCommand(['plan', folder, ...mode], io, { env: KEY_ENV, fetch }), 1);
      assert.deepEqual(captured, { stdout: '', stderr: lockedMessage(folder) });
      assert.equal(calls.count, 0);
    });
    assert.deepEqual(await readdir(folder), filesBefore, mode[0]);
    assert.equal(await readFile(join(folder, 'plan.json'), 'utf8'), startPlanText);
  }
});

test('plan --preview writes nothing, so it neither needs the lock nor takes it', async (t) => {
  const { folder } = await writeJob(t);
  await withPlanLock(folder, async () => {
    await previewDigest(folder);
  });
});

// ── While check or plan is at work ───────────────────────────────────────────

test('an edit is refused while check is at work', async (t) => {
  const { folder, opsPath } = await writeJob(t);
  // check takes the lock before it first waits for a file, so it already holds it here.
  const checking = runCheckCommand([folder], captureIo().io);
  const { io, captured } = captureIo();
  assert.equal(await runEditCommand([folder, '--ops', opsPath], io), 1);
  assert.equal(captured.stderr, lockedMessage(folder));
  await checking;
  assert.ok(!existsSync(planLockPath(folder)));
});

test('plan holds the lock from its first step until plan.json is written', async (t) => {
  const { folder } = await writeJob(t);
  const lockSeen: boolean[] = [];
  const { io } = captureIo((text) => {
    if (text.startsWith('Done: ')) lockSeen.push(existsSync(planLockPath(folder)));
  });
  assert.equal(await runPlanCommand(['plan', folder, '--stand-in'], io, { env: {}, fetch: failingFetch().fetch }), 0);
  assert.deepEqual(lockSeen, [true, true, true, true]);
  assert.ok(!existsSync(planLockPath(folder)));
});
