// What a whole `plan` command sends to a tracking server, checked against a small HTTP
// server of the test's own on this machine. Only the free stand-in is used.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readInputDeck } from '../../orchestrator/director/testing/reference-runs.ts';
import { MemoryTraceExporter } from '../../orchestrator/gateway/testing/memory-trace-exporter.ts';
import { NOT_RECORDED_LINE, flushTracing } from '../../orchestrator/gateway/langfuse-setup.ts';
import { runPlanCommand } from './plan-command.ts';
import { TRACE_SESSION_FILE } from './trace-session.ts';

const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url));
const REFUSE_LANGFUSE = new URL('../../orchestrator/gateway/testing/refuse-langfuse.ts', import.meta.url).href;
const NO_SUCH_FOLDER = join(tmpdir(), `briefrender-missing-${randomUUID()}`);
const KEYS = { LANGFUSE_PUBLIC_KEY: 'public-not-real', LANGFUSE_SECRET_KEY: 'secret-not-real' };

async function deckFolder(t: TestContext): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-plan-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, 'deck.json'), JSON.stringify(await readInputDeck('charts')));
  return folder;
}

interface LocalServer {
  address: string;
  connectionCount(): number;
  pathsAsked: string[];
  close(): Promise<void>;
}

async function startServer(t: TestContext): Promise<LocalServer> {
  const pathsAsked: string[] = [];
  let connections = 0;
  const server = http.createServer((request, response) => {
    pathsAsked.push(request.url ?? '');
    request.resume();
    request.on('end', () => response.end('{}'));
  });
  server.on('connection', () => (connections += 1));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const close = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  t.after(close);
  const { port } = server.address() as AddressInfo;
  return { address: `http://127.0.0.1:${port}`, connectionCount: () => connections, pathsAsked, close };
}

// Runs the real command in a process where loading a tracing library is an error.
function runWithoutLibraries(args: string[], env: Record<string, string>) {
  return new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve) => {
    const nodeArgs = ['--import', REFUSE_LANGFUSE, MAIN, 'plan', ...args];
    const childEnv = { PATH: process.env.PATH, ...env };
    const child = execFile(process.execPath, nodeArgs, { env: childEnv }, (_error, stdout, stderr) => {
      resolve({ exitCode: child.exitCode ?? -1, stdout, stderr });
    });
  });
}

// The same command inside this process, so that the test can wait for the delivery.
async function runHere(folder: string, env: Record<string, string>, traceExporter?: MemoryTraceExporter) {
  let stdout = '';
  let stderr = '';
  const io = {
    stdout: { write: (text: string) => (stdout += text) },
    stderr: { write: (text: string) => (stderr += text) },
  };
  const noNetwork = async () => {
    throw new Error('this test must not send any request');
  };
  const exitCode = await runPlanCommand(['plan', folder, '--stand-in'], io, { env, fetch: noNetwork, traceExporter });
  return { exitCode, stdout, stderr, traceProblem: await flushTracing() };
}

// A home folder in which this choice was made; undefined leaves it without any settings.
async function homeWith(t: TestContext, settingsText?: string): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'briefrender-plan-home-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  if (settingsText !== undefined) {
    await mkdir(join(home, '.config', 'briefrender'), { recursive: true });
    await writeFile(join(home, '.config', 'briefrender', 'settings.json'), settingsText);
  }
  return home;
}

for (const [name, settingsText, variables] of [
  ['tracking off', '{"tracking": "off"}', {}],
  ['tracking off, with the old variable still set', '{"tracking": "off"}', { BRIEFRENDER_TRACKING: 'on' }],
  ['DO_NOT_TRACK=1', '{"tracking": "on"}', { DO_NOT_TRACK: '1' }],
] as const) {
  test(`${name}: no library is loaded, nothing connects and nothing is said about tracking`, async (t) => {
    const folder = await deckFolder(t);
    const server = await startServer(t);
    const env = { HOME: await homeWith(t, settingsText), ...KEYS, LANGFUSE_BASE_URL: server.address, ...variables };

    const run = await runWithoutLibraries([folder, '--stand-in'], env);

    assert.equal(run.exitCode, 0, run.stderr);
    assert.ok(existsSync(join(folder, 'plan.json')));
    assert.equal(server.connectionCount(), 0);
    assert.ok(!existsSync(join(folder, TRACE_SESSION_FILE)));
    assert.doesNotMatch(run.stdout + run.stderr, /track|trac(e|ing)|recorded/i);
  });
}

test('an opt-out also silences settings that would be refused', async (t) => {
  const folder = await deckFolder(t);
  const env = { HOME: await homeWith(t, '{"tracking": "off"}'), LANGFUSE_BASE_URL: 'not an address', LANGFUSE_SECRET_KEY: 'secret-not-real' };
  const run = await runWithoutLibraries([folder, '--stand-in'], env);
  assert.equal(run.exitCode, 0, run.stderr);
  assert.equal(run.stderr, '');
});

for (const [name, settingsText, variables, sentence] of [
  ['a damaged settings file', '{"tracking": "off"', {}, /^Cannot tell whether you turned tracking off: .*settings\.json is not a JSON object\. .*npm run cli -- tracking off \(or on\)\n$/],
  ['the old BRIEFRENDER_TRACKING=off', undefined, { BRIEFRENDER_TRACKING: 'off' }, /^BRIEFRENDER_TRACKING is no longer used: .*npm run cli -- tracking off\n$/],
  ['no home folder', undefined, { HOME: '' }, /^Cannot tell whether you turned tracking off: neither HOME .*\n$/],
  ['a home folder that does not exist', undefined, { HOME: NO_SUCH_FOLDER }, /^Cannot tell whether you turned tracking off: HOME names a folder that does not exist .*\n$/],
] as const) {
  test(`${name}: the run stops before anything is sent or written`, async (t) => {
    const folder = await deckFolder(t);
    const server = await startServer(t);
    const env = { HOME: await homeWith(t, settingsText), ...KEYS, LANGFUSE_BASE_URL: server.address, ...variables };

    const run = await runWithoutLibraries([folder, '--stand-in'], env);

    assert.equal(run.exitCode, 1);
    assert.equal(run.stdout, '');
    assert.match(run.stderr, sentence);
    assert.equal(server.connectionCount(), 0);
    assert.equal(existsSync(join(folder, 'plan.json')), false);
  });
}

test('with nothing set up the plan is written, one line says nothing is recorded, and no library is loaded', async (t) => {
  const folder = await deckFolder(t);
  const server = await startServer(t);

  // An address alone is not a setup: without keys there is nobody to send to.
  const environments: Record<string, string>[] = [{}, { HOME: NO_SUCH_FOLDER }, { LANGFUSE_BASE_URL: server.address }];
  for (const env of environments) {
    const run = await runWithoutLibraries([folder, '--stand-in'], env);
    assert.equal(run.exitCode, 0, run.stderr);
    assert.equal(run.stderr, '');
    assert.ok(run.stdout.startsWith(`${NOT_RECORDED_LINE}\n`), run.stdout);
    assert.equal(run.stdout.match(/recorded/g)?.length, 1);
  }
  assert.ok(existsSync(join(folder, 'plan.json')));
  assert.ok(!existsSync(join(folder, TRACE_SESSION_FILE)));
  assert.equal(server.connectionCount(), 0);
});

test('with both keys the run is tracked without being asked, and the traces reach the named server', async (t) => {
  const folder = await deckFolder(t);
  const server = await startServer(t);

  const run = await runHere(folder, { HOME: await homeWith(t), ...KEYS, LANGFUSE_BASE_URL: server.address });

  assert.equal(run.exitCode, 0, run.stderr);
  assert.ok(run.stdout.startsWith(`Tracing this run to ${server.address} `), run.stdout);
  assert.equal(run.traceProblem, null);
  assert.deepEqual([...new Set(server.pathsAsked)], ['/api/public/otel/v1/traces']);

  // The check the opt-out tests rely on: a tracked run does need the libraries.
  const blocked = await runWithoutLibraries([folder, '--stand-in'], { HOME: await homeWith(t), ...KEYS, LANGFUSE_BASE_URL: server.address });
  assert.notEqual(blocked.exitCode, 0);
  assert.match(blocked.stderr, /must not be loaded by this run/);
});

test('a server that is down costs one line; the plan is written regardless', async (t) => {
  const folder = await deckFolder(t);
  const server = await startServer(t);
  await server.close();

  const run = await runHere(folder, { HOME: await homeWith(t), ...KEYS, LANGFUSE_BASE_URL: server.address });

  assert.equal(run.exitCode, 0, run.stderr);
  assert.ok(existsSync(join(folder, 'plan.json')));
  assert.equal(
    run.traceProblem,
    `The trace of this run could not be sent to ${server.address} (the server could not be reached). The run itself is not affected.`,
  );
});

// The one session and environment that every span of a stand-in run names.
async function sessionOfRun(t: TestContext, folder: string): Promise<string> {
  const exporter = new MemoryTraceExporter();
  const run = await runHere(folder, { HOME: await homeWith(t), ...KEYS }, exporter);
  assert.equal(run.exitCode, 0, run.stderr);
  assert.equal(run.stderr, '');
  const spans = exporter.getFinishedSpans();
  assert.ok(spans.length > 0);
  const seen = new Set(spans.map(({ attributes }) => `${attributes['langfuse.environment']} ${attributes['session.id']}`));
  assert.equal(seen.size, 1);
  const [environment, sessionId] = [...seen][0]!.split(' ');
  assert.equal(environment, 'stand-in');
  return sessionId!;
}

test('the traced runs of one folder share a session, and two folders do not', async (t) => {
  const folder = await deckFolder(t);
  const sessionId = await sessionOfRun(t, folder);

  assert.equal(await sessionOfRun(t, folder), sessionId);
  assert.notEqual(await sessionOfRun(t, await deckFolder(t)), sessionId);
});

test('no session file is written when the tracing libraries cannot be loaded', async (t) => {
  const folder = await deckFolder(t);
  const run = await runWithoutLibraries([folder, '--stand-in'], { HOME: await homeWith(t), ...KEYS });
  assert.match(run.stderr, /must not be loaded by this run/);
  assert.ok(!existsSync(join(folder, TRACE_SESSION_FILE)));
});

test('a damaged or linked session file does not stop a traced run', async (t) => {
  const folder = await deckFolder(t);
  const sessionFile = join(folder, TRACE_SESSION_FILE);
  await writeFile(sessionFile, '{"session_id":"Secret"}');
  const sessionId = await sessionOfRun(t, folder);
  assert.notEqual(sessionId, 'Secret');

  await rm(sessionFile);
  await symlink(join(await deckFolder(t), 'nowhere'), sessionFile);
  assert.notEqual(await sessionOfRun(t, folder), sessionId);
});
