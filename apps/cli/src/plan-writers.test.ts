// `edit`, `check` and `plan` all write plan.json. These tests run them against each other: only
// one may work on the file at a time, the others are refused in one sentence, and the lock file
// is gone however a command ends. No request leaves this machine: every fetch here is a fake.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { planFingerprint } from '../../orchestrator/director/plan-fingerprint.ts';
import { readInputDeck, readReferenceRun } from '../../orchestrator/director/testing/reference-runs.ts';
import { runCheckCommand } from './check-command.ts';
import type { CliIo } from './cli.ts';
import { runEditCommand } from './edit-command.ts';
import { runPlanCommand } from './plan-command.ts';
import type { InterruptSignal, PlanEnvironment } from './plan-command.ts';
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
  await writeFile(opsPath, JSON.stringify({ base_revision: startPlan.revision ?? 0, base_fingerprint: planFingerprint(parseVideoPlan(startPlan)), ops }));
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
  assert.equal(await runPlanCommand(['plan', folder, '--stand-in', '--replace'], io, { env: {}, fetch: failingFetch().fetch }), 0);
  assert.deepEqual(lockSeen, [true, true, true, true]);
  assert.ok(!existsSync(planLockPath(folder)));
});

// ── The lock file is gone afterwards ─────────────────────────────────────────

test('check removes the lock when it refuses a file', async (t) => {
  const { folder } = await writeJob(t);
  await writeFile(join(folder, 'plan.json'), 'not JSON');
  assert.equal(await runCheckCommand([folder], captureIo().io), 1);
  assert.ok(!existsSync(planLockPath(folder)));
});

test('a paid run removes the lock when it is refused, when it fails and when it is interrupted', async (t) => {
  const { folder } = await writeJob(t);
  const digest = await previewDigest(folder);

  const wrongDigest = '0'.repeat(64);
  const refused = await runPlanCommand(['plan', folder, '--confirm-cost', wrongDigest], captureIo().io, { env: KEY_ENV, fetch: failingFetch().fetch });
  assert.equal(refused, 1);
  assert.ok(!existsSync(planLockPath(folder)), 'refused');

  const { calls, fetch } = failingFetch();
  const failed = await runPlanCommand(['plan', folder, '--confirm-cost', digest, '--replace'], captureIo().io, { env: KEY_ENV, fetch });
  assert.equal(failed, 1);
  assert.ok(calls.count > 0);
  assert.ok(!existsSync(planLockPath(folder)), 'failed');

  // Interrupted by the command's own hook at the first request, which is never answered.
  let interrupt: (signal: InterruptSignal) => void = () => {};
  const environment: PlanEnvironment = {
    env: KEY_ENV,
    fetch: (() => {
      interrupt('SIGINT');
      return new Promise(() => {});
    }) as unknown as typeof globalThis.fetch,
    onInterrupt: (listener) => {
      interrupt = listener;
      return () => {};
    },
  };
  assert.equal(await runPlanCommand(['plan', folder, '--confirm-cost', digest, '--replace'], captureIo().io, environment), 130);
  assert.ok(!existsSync(planLockPath(folder)), 'interrupted');
});

// ── Real processes ───────────────────────────────────────────────────────────

// Starts a script that says "ready" and then waits for a line on stdin. The child is killed when
// its test ends: one left waiting would keep a failed test run alive.
async function startChild(t: TestContext, folder: string, source: string, args: string[]): Promise<ChildProcess> {
  const scriptPath = join(folder, 'child.mjs');
  await writeFile(scriptPath, source);
  const child = spawn(process.execPath, [scriptPath, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => child.kill('SIGKILL'));
  await once(child.stdout as NodeJS.ReadableStream, 'data');
  return child;
}

async function stderrAndExit(child: ChildProcess): Promise<{ stderr: string; exit: unknown[] }> {
  let stderr = '';
  child.stderr?.setEncoding('utf8').on('data', (text: string) => (stderr += text));
  const exit = await once(child, 'close');
  return { stderr, exit };
}

const raceSource = `
import { once } from 'node:events';
import { runCli } from ${JSON.stringify(new URL('./cli.ts', import.meta.url).href)};
process.stdout.write('ready');
await once(process.stdin, 'data');
process.exitCode = await runCli(process.argv.slice(2), { stdout: { write() {} }, stderr: process.stderr });
process.stdin.destroy();
`;

test('check and edit started at the same moment never lose an update', { timeout: 120_000 }, async (t) => {
  const { folder, opsPath } = await writeJob(t);
  for (let round = 0; round < 10; round += 1) {
    await writeFile(join(folder, 'plan.json'), startPlanText);
    const edit = await startChild(t, folder, raceSource, ['edit', folder, '--ops', opsPath]);
    const check = await startChild(t, folder, raceSource, ['check', folder]);
    const results = Promise.all([stderrAndExit(edit), stderrAndExit(check)]);
    edit.stdin?.write('go\n');
    check.stdin?.write('go\n');
    const [editResult, checkResult] = await results;

    // Each one either did its work, which must still be in the file, or was refused by the lock.
    const plan = JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8')) as Record<string, unknown>;
    const editWasRefused = editResult.stderr === lockedMessage(folder);
    const checkWasRefused = checkResult.stderr === lockedMessage(folder);
    assert.ok(!(editWasRefused && checkWasRefused), `round ${round}: one of them works`);
    assert.equal(editResult.stderr, editWasRefused ? lockedMessage(folder) : '', `round ${round}`);
    assert.equal(checkResult.stderr, checkWasRefused ? lockedMessage(folder) : '', `round ${round}`);
    assert.equal(plan.outline, editWasRefused ? startPlan.outline : 'edited', `round ${round}`);
    assert.equal((plan.fact_check ?? null) === null, checkWasRefused, `round ${round}`);
    assert.ok(!existsSync(planLockPath(folder)), `round ${round}`);
  }
});

// A paid run with a made-up key and a fake fetch that never answers. It listens for signals as
// main.ts does, and ends the process as main.ts does. The command removes its listener right
// after it has written the cost record; the lock must still be there at that moment.
const paidRunSource = `
import { existsSync } from 'node:fs';
import { runPlanCommand } from ${JSON.stringify(new URL('./plan-command.ts', import.meta.url).href)};
const [folder, digest] = process.argv.slice(2);
const lockPath = folder + '/plan.json.lock';
const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
const environment = {
  env: ${JSON.stringify(KEY_ENV)},
  fetch: () => { process.stdout.write('sending'); setInterval(() => {}, 1_000); return new Promise(() => {}); },
  onInterrupt: (listener) => {
    signals.forEach((signal) => process.on(signal, listener));
    return () => {
      if (!existsSync(lockPath)) process.stderr.write('the lock was removed too early\\n');
      signals.forEach((signal) => process.off(signal, listener));
    };
  },
};
const io = { stdout: { write() {} }, stderr: process.stderr };
process.exit(await runPlanCommand(['plan', folder, '--confirm-cost', digest, '--replace'], io, environment));
`;

test('a signal during a paid run still leaves the cost record, and no lock', { timeout: 60_000 }, async (t) => {
  const { folder } = await writeJob(t);
  const digest = await previewDigest(folder);
  for (const [signal, expectedExitCode] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]] as const) {
    await rm(join(folder, 'plan-cost.json'), { force: true });
    // The first thing this child prints is that a request is on its way.
    const child = await startChild(t, folder, paidRunSource, [folder, digest]);
    assert.ok(existsSync(planLockPath(folder)), signal);
    child.kill(signal);
    const { stderr, exit } = await stderrAndExit(child);

    const recordPath = join(folder, 'plan-cost.json');
    assert.equal(stderr, `Interrupted by ${signal}. What was sent so far is recorded in ${recordPath}.\n`);
    assert.deepEqual(exit, [expectedExitCode, null]);
    assert.ok(existsSync(recordPath), signal);
    assert.ok(!existsSync(planLockPath(folder)), signal);
  }
});
