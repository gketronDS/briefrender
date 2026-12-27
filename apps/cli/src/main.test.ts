// What only main.ts does, tested in a child process: it sends the traces before the process
// ends, and it ends quietly when the reader of its output has gone. The Langfuse server is a
// small stand-in on this machine, and the keys are made up.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { Scene, VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { planFingerprint } from '../../orchestrator/director/plan-fingerprint.ts';
import { readInputDeck, readReferenceRun } from '../../orchestrator/director/testing/reference-runs.ts';
import { writeMarkerJob } from '../../media-executor/src/testing/marker-job.ts';
import { readReferenceDeckJson } from '../../media-executor/src/testing/fixture-decks.ts';
import { rememberDraft } from './draft-record.ts';

const MAIN_TS_PATH = fileURLToPath(new URL('./main.ts', import.meta.url));

// Runs `plan --stand-in` with tracing to a server that answers with `answer`.
async function runTracedPlan(t: TestContext, answer: RequestListener): Promise<{ exitCode: number; stdout: string; stderr: string; address: string }> {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-main-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, 'deck.json'), JSON.stringify(await readReferenceDeckJson('charts')));

  const server = createServer(answer);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const env = {
    PATH: process.env.PATH,
    // No settings are stored in it, so tracking is on.
    HOME: folder,
    LANGFUSE_BASE_URL: address,
    LANGFUSE_PUBLIC_KEY: 'public-not-real',
    LANGFUSE_SECRET_KEY: 'secret-not-real',
  };
  const child = spawn(process.execPath, [MAIN_TS_PATH, 'plan', folder, '--stand-in'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill('SIGKILL'));
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (text: string) => (stdout += text));
  child.stderr.setEncoding('utf8').on('data', (text: string) => (stderr += text));
  const [exitCode] = (await once(child, 'close')) as [number];
  return { exitCode, stdout, stderr, address };
}

test('a short traced run sends its traces before the process ends', { timeout: 60_000 }, async (t) => {
  const requestedPaths: (string | undefined)[] = [];
  const run = await runTracedPlan(t, (request, response) => {
    requestedPaths.push(request.url);
    request.resume().on('end', () => response.end('{}'));
  });

  assert.equal(run.exitCode, 0, run.stderr);
  assert.equal(run.stderr, '');
  assert.deepEqual(requestedPaths, ['/api/public/otel/v1/traces']);
});

test('a server that never answers costs one line and a short wait, not the run', { timeout: 60_000 }, async (t) => {
  // The request is read but never answered, so its connection stays open.
  const run = await runTracedPlan(t, (request) => request.resume());

  assert.equal(run.exitCode, 0, run.stderr);
  assert.ok(run.stderr.startsWith(`The trace of this run could not be sent to ${run.address} (`), run.stderr);
  assert.ok(run.stderr.endsWith('). The run itself is not affected.\n'), run.stderr);
  assert.equal(run.stderr.split('\n').length, 2, run.stderr);
  assert.match(run.stdout, /Wrote .*plan\.json/);
});

// ── Ctrl-C while the counts of check or render are sent ──────────────────────

// The variables that make the counts go to the server at `address`.
type PlaceVariables = (address: string) => Record<string, string>;

const TRACKING_SERVER: PlaceVariables = (address) => ({
  LANGFUSE_BASE_URL: address,
  LANGFUSE_PUBLIC_KEY: 'public-not-real',
  LANGFUSE_SECRET_KEY: 'secret-not-real',
});
const TRACE_STORAGE: PlaceVariables = (address) => ({
  BRIEFRENDER_TRACE_STORE: 's3://trace-bucket/traces',
  BRIEFRENDER_TRACE_STORE_ENDPOINT: address,
  BRIEFRENDER_TRACE_STORE_REGION: 'auto',
  BRIEFRENDER_TRACE_STORE_PATH_STYLE: '1',
  AWS_ACCESS_KEY_ID: 'made-up',
  AWS_SECRET_ACCESS_KEY: 'made-up',
});

// Runs a command on a recorded draft, against a server that takes the counts and never answers,
// and sends `signals` once the counts have arrived there.
async function interruptWhileSending(t: TestContext, argvFor: (folder: string) => string[], signals: NodeJS.Signals[], placeVariables = TRACKING_SERVER) {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-main-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeMarkerJob(folder);
  const plan = parseVideoPlan(JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8')));
  await rememberDraft(folder, plan, {
    environment: 'stand-in',
    sessionId: '6f1c1f5e-0f0e-4f53-9d0c-0b7a1f6d2c11',
    traceId: '0af7651916cd43dd8448eb211c80319c',
    rootSpanId: 'b7ad6b7169203331',
    prompts: [],
  });

  const server = createServer();
  const arrived = once(server, 'request');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const env = {
    PATH: process.env.PATH,
    HOME: folder,
    ...placeVariables(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
  };
  const child = spawn(process.execPath, [MAIN_TS_PATH, ...argvFor(folder)], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  t.after(() => child.kill('SIGKILL'));
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (text: string) => (stderr += text));
  const closed = once(child, 'close');
  await arrived;
  const signalledAt = Date.now();
  for (const signal of signals) {
    child.kill(signal);
  }
  const [exitCode, endedBySignal] = (await closed) as [number | null, NodeJS.Signals | null];
  return { folder, exitCode, endedBySignal, stderr, waitedMs: Date.now() - signalledAt };
}

const STOPPED_SENDING = 'Stopped waiting for the counts to be sent or saved, so they may be missing from the trace. The command itself had finished.\n';

// The marker plan does not pass the check, so its own exit code is 1.
const FINISHED_COMMANDS = [
  { name: 'check', ownExitCode: 1, argvFor: (folder: string) => ['check', folder] },
  { name: 'render', ownExitCode: 0, argvFor: (folder: string) => ['render', folder, '--size', '720p'] },
];

for (const { name, ownExitCode, argvFor } of FINISHED_COMMANDS) {
  for (const signals of [['SIGINT'], ['SIGHUP', 'SIGTERM']] as NodeJS.Signals[][]) {
    test(`${name}: ${signals.join(' and ')} while its counts are sent ends the wait, not the command's own exit code`, { timeout: 120_000 }, async (t) => {
      const run = await interruptWhileSending(t, argvFor, signals);
      assert.deepEqual([run.exitCode, run.endedBySignal], [ownExitCode, null], run.stderr);
      // Two signals can end the process before the line is written.
      assert.ok(run.stderr === STOPPED_SENDING || (signals.length > 1 && run.stderr === ''), run.stderr);
      // Without the signal the wait is over 5 seconds.
      assert.ok(run.waitedMs < 3000, `${run.waitedMs} ms`);
      if (name === 'render') {
        assert.ok((await readFile(join(run.folder, 'video.mp4'))).length > 0);
      }
    });
  }
}

test('the line about an ended wait is also true of a trace storage', { timeout: 60_000 }, async (t) => {
  const run = await interruptWhileSending(t, (folder) => ['check', folder], ['SIGINT'], TRACE_STORAGE);
  assert.deepEqual([run.exitCode, run.endedBySignal, run.stderr], [1, null, STOPPED_SENDING]);
});

// ── A reader that closes early ───────────────────────────────────────────────

// More than a pipe holds (64 KiB on Linux). A shorter output fits in the pipe, so the write
// can succeed although nobody reads it, and the test would show nothing.
const PIPE_BUFFER_BYTES = 65_536;

// Runs `main.ts <args> | head -n 1` in a shell, with real pipes. The shell writes the exit code
// of main.ts, not of head, after whatever main.ts wrote to stderr.
async function runIntoHead(t: TestContext, args: string[]): Promise<{ stdout: string; stderr: string }> {
  const script = '{ "$@"; echo "exit $?" >&2; } | head -n 1';
  const child = spawn('sh', ['-c', script, 'sh', process.execPath, MAIN_TS_PATH, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill('SIGKILL'));
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (text: string) => (stdout += text));
  child.stderr.setEncoding('utf8').on('data', (text: string) => (stderr += text));
  await once(child, 'close');
  return { stdout, stderr };
}

// A job folder whose plan has 200 scenes. Each id holds 60 zero-width spaces, which are printed
// as six characters each, so one line about each scene is already more than a pipe holds.
async function writeLongJob(t: TestContext): Promise<{ folder: string; plan: VideoPlan }> {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-main-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const recorded = parseVideoPlan((await readReferenceRun('basic-shapes', 'standard')).video_plan);
  const firstScene = recorded.scenes[0] as Scene;
  const scenes = Array.from({ length: 200 }, (_, index) => ({ ...firstScene, id: `scn_${index}${'\u200b'.repeat(60)}`, duration: 1 }));
  const plan = { ...recorded, scenes };
  await writeFile(join(folder, 'deck.json'), JSON.stringify(await readInputDeck('basic-shapes')));
  await writeFile(join(folder, 'plan.json'), JSON.stringify(plan));
  return { folder, plan };
}

test('inspect ends quietly with its own exit code when its reader closes early', { timeout: 60_000 }, async (t) => {
  const { folder } = await writeLongJob(t);
  const run = await runIntoHead(t, ['inspect', folder, '--json']);

  assert.equal(run.stdout, '{\n');
  assert.equal(run.stderr, 'exit 0\n');
});

test('edit ends quietly with its own exit code when its reader closes early, and the edit is kept', { timeout: 60_000 }, async (t) => {
  const { folder, plan } = await writeLongJob(t);
  const ops = plan.scenes.map((scene) => ({ op: 'replace', path: `/scenes/${scene.id}/duration`, value: 2 }));
  const opsPath = join(folder, 'ops.json');
  await writeFile(opsPath, JSON.stringify({ base_revision: plan.revision, base_fingerprint: planFingerprint(plan), ops }));
  const run = await runIntoHead(t, ['edit', folder, '--ops', opsPath]);

  assert.match(run.stdout, /^Edited scn_0\\u200b.*: duration\n$/);
  assert.ok(run.stdout.length * plan.scenes.length > PIPE_BUFFER_BYTES, 'the output is longer than a pipe holds');
  assert.equal(run.stderr, 'exit 0\n');
  const written = parseVideoPlan(JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8')));
  assert.equal(written.revision, plan.revision + 1);
});

test('a refused command keeps its own exit code when nobody reads what it says', { timeout: 60_000 }, async (t) => {
  const child = spawn('sh', ['-c', '{ "$@" 2>&1; echo "exit $?" >&2; } | true', 'sh', process.execPath, MAIN_TS_PATH], { stdio: ['ignore', 'ignore', 'pipe'] });
  t.after(() => child.kill('SIGKILL'));
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (text: string) => (stderr += text));
  await once(child, 'close');
  assert.equal(stderr, 'exit 2\n');
});
