// The whole command with a folder or a small S3 server as the store. Langfuse is stood in for by
// a function in place of fetch, or by a small server on this machine.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { startFakeS3 } from '../../orchestrator/trace-store/testing/fake-s3.ts';
import { traceFileBytes } from '../../orchestrator/trace-store/testing/trace-files.ts';
import { MAX_TRACE_FILE_BYTES, newTraceFileName } from '../../orchestrator/trace-store/trace-store.ts';
import { runCli } from './cli.ts';
import type { InterruptSignal } from './plan-command.ts';
import { runTrackingCollectCommand } from './tracking-collect-command.ts';
import { TRACKING_COLLECT_USAGE_LINE } from './tracking-command.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-tracking-collect-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

// The library that reads S3 storage takes its sign-in from here, never from the person's own.
const credentialsFile = join(scratch, 'credentials');
for (const name of Object.keys(process.env).filter((variable) => variable.startsWith('AWS_'))) {
  delete process.env[name];
}
Object.assign(process.env, { AWS_SHARED_CREDENTIALS_FILE: credentialsFile, AWS_CONFIG_FILE: join(scratch, 'config'), AWS_EC2_METADATA_DISABLED: 'true' });
const signIn = (keyId: string) => writeFile(credentialsFile, `[default]\naws_access_key_id = ${keyId}\naws_secret_access_key = not-real\n`);

const nameAt = (time: string) => newTraceFileName(new Date(time));

// One computer: a folder with traces, a place for the collector's list, and a Langfuse that
// remembers what it was sent. `answer` may be changed between rounds.
async function setUp() {
  const folder = await mkdtemp(join(scratch, 'case-'));
  const traces = join(folder, 'traces');
  await mkdir(traces);
  const langfuse = { posted: [] as Buffer[], answer: (): Response | Promise<Response> => new Response('{}') };
  const send: typeof fetch = async (_url, init) => {
    langfuse.posted.push(Buffer.from(init?.body as Uint8Array<ArrayBuffer>));
    return langfuse.answer();
  };
  const env: Record<string, string> = { HOME: folder, XDG_STATE_HOME: join(folder, 'state'), LANGFUSE_PUBLIC_KEY: 'public-not-real', LANGFUSE_SECRET_KEY: 'secret-not-real' };
  const stateFolder = join(folder, 'state', 'briefrender', 'trace-collector');
  const save = (name: string, bytes: Uint8Array | string = traceFileBytes()) => writeFile(join(traces, name), bytes);

  async function collect(place = traces, extraEnv: Record<string, string> = {}) {
    let stdout = '';
    let stderr = '';
    const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
    const exitCode = await runCli(['tracking', 'collect', place], io, { env: { ...env, ...extraEnv }, fetch: send });
    return { exitCode, stdout, stderr };
  }
  return { traces, stateFolder, langfuse, send, env, save, collect };
}

const lastLine = (text: string) => text.trimEnd().split('\n').at(-1);

test('new files are posted unchanged in the order of their names, and a second round posts nothing', async () => {
  const { traces, stateFolder, langfuse, save, collect } = await setUp();
  const [first, second] = [traceFileBytes('1767323045678000000'), traceFileBytes('1767409445678000000')];
  await save(nameAt('2026-01-03T00:00:00Z'), second);
  await save(nameAt('2026-01-02T00:00:00Z'), first);

  const done = await collect();
  const [listName = ''] = await readdir(stateFolder);
  assert.deepEqual(done, {
    exitCode: 0,
    stdout: `Loading traces from ${traces} into http://localhost:3000.\nThe list of files already loaded is ${join(stateFolder, listName)}\nLoaded 2 new trace files.\n`,
    stderr: '',
  });
  assert.deepEqual(langfuse.posted, [Buffer.from(first), Buffer.from(second)]);
  assert.match(langfuse.posted[0]!.toString(), /"startTimeUnixNano":"1767323045678000000","endTimeUnixNano":"1767323047178000000"/);

  const again = await collect();
  assert.equal(lastLine(again.stdout), 'Loaded 0 new trace files.');
  assert.equal(langfuse.posted.length, 2);
  assert.equal((await readdir(traces)).length, 2, 'the store is only read');
});

test('a file that arrives late with an older name is still loaded', async () => {
  const { langfuse, save, collect } = await setUp();
  await save(nameAt('2026-01-03T00:00:00Z'));
  await collect();
  await save(nameAt('2026-01-01T00:00:00Z'));
  assert.equal(lastLine((await collect()).stdout), 'Loaded 1 new trace file.');
  assert.equal(langfuse.posted.length, 2);
});

test('names that have left the store are forgotten, but not when the store is empty', async () => {
  const { traces, stateFolder, langfuse, save, collect } = await setUp();
  const [old, recent] = [nameAt('2026-01-01T00:00:00Z'), nameAt('2026-01-02T00:00:00Z')];
  await save(old);
  await save(recent);
  await collect();
  const listPath = join(stateFolder, (await readdir(stateFolder))[0]!);
  const listedNames = async () => JSON.parse(await readFile(listPath, 'utf8')).files.map(([name]: [string]) => name);

  // An unconnected drive looks like an empty folder.
  await rename(traces, `${traces}-away`);
  await mkdir(traces);
  await collect();
  assert.deepEqual(await listedNames(), [old, recent]);
  await rm(traces, { recursive: true });
  await rename(`${traces}-away`, traces);

  await rm(join(traces, old));
  await collect();
  assert.deepEqual(await listedNames(), [recent]);
  assert.equal(langfuse.posted.length, 2);
});

test('while Langfuse is off or busy nothing is lost, and the round stops at the first file', async () => {
  const { langfuse, save, collect } = await setUp();
  await save(nameAt('2026-01-01T00:00:00Z'));
  await save(nameAt('2026-01-02T00:00:00Z'));
  langfuse.answer = () => Promise.reject(new Error('refused'));
  const off = await collect();
  assert.equal(off.exitCode, 4);
  assert.equal(off.stderr, 'Langfuse at http://localhost:3000 could not be reached or did not answer.\n');
  langfuse.answer = () => new Response('', { status: 503 });
  assert.equal((await collect()).exitCode, 4);
  langfuse.answer = () => new Response('', { status: 401 });
  assert.equal((await collect()).exitCode, 1);
  assert.equal(langfuse.posted.length, 3);

  langfuse.answer = () => new Response('{}');
  assert.equal(lastLine((await collect()).stdout), 'Loaded 2 new trace files.');
});

test('a rejected, oversized, linked or unreadable file is reported once, and the rest is loaded', async () => {
  const { traces, langfuse, save, collect } = await setUp();
  const names = ['01', '02', '03', '04', '05'].map((day) => nameAt(`2026-01-${day}T00:00:00Z`));
  const [rejected, oversized, linked, notJson, good] = names as [string, string, string, string, string];
  await save(rejected);
  await save(oversized, '');
  // Takes no room on the disk.
  await truncate(join(traces, oversized), MAX_TRACE_FILE_BYTES + 1);
  await writeFile(join(traces, '..', 'private.json'), traceFileBytes());
  await symlink(join(traces, '..', 'private.json'), join(traces, linked));
  await save(notJson, 'half a fi');
  await save(good);
  const answers = [new Response('', { status: 400 }), new Response('{}')];
  langfuse.answer = () => answers.shift()!;

  const round = await collect();
  assert.equal(round.exitCode, 1);
  assert.equal(lastLine(round.stdout), 'Loaded 1 new trace file.');
  assert.deepEqual(round.stderr.trimEnd().split('\n'), [
    `Langfuse rejected ${rejected} (HTTP 400); it is not sent again.`,
    `${oversized} is too large for a trace file; it is not read again.`,
    `${linked} is a link or something else that is not a plain file; it is not read again.`,
    `${notJson} does not hold a trace; it is not read again.`,
  ]);
  const again = await collect();
  assert.deepEqual([again.exitCode, again.stderr, langfuse.posted.length], [0, '', 2]);
});

test('a hostile name is never read, and shown escaped', async (t) => {
  const { langfuse, collect } = await setUp();
  const fake = await startFakeS3(t);
  await signIn('valid');
  fake.objects.set('trace-bucket/traces/../../x\u001b[31m\n.json', Buffer.from(traceFileBytes()));
  fake.objects.set('trace-bucket/traces/\u001b[31m\n.json', Buffer.from(traceFileBytes()));
  const round = await collect('s3://trace-bucket/traces', s3Env(fake.endpoint));
  assert.equal(round.exitCode, 0);
  assert.equal(round.stderr, 'Left alone 1 file whose name is not that of a trace file: "\\u001b[31m\\n.json".\n');
  assert.equal(fake.requests.length, 1);
  assert.equal(langfuse.posted.length, 0);
});

function s3Env(endpoint: string): Record<string, string> {
  return { BRIEFRENDER_TRACE_STORE_ENDPOINT: endpoint, BRIEFRENDER_TRACE_STORE_REGION: 'auto', BRIEFRENDER_TRACE_STORE_PATH_STYLE: '1' };
}

test('more than 1,000 files in S3-style storage are all loaded, once, and the storage is only read', async (t) => {
  const { langfuse, collect } = await setUp();
  const fake = await startFakeS3(t);
  await signIn('valid');
  for (let index = 0; index < 1_050; index += 1) {
    fake.objects.set(`trace-bucket/traces/${newTraceFileName(new Date(index))}`, Buffer.from(traceFileBytes()));
  }
  for (const expected of ['Loaded 1050 new trace files.', 'Loaded 0 new trace files.']) {
    const round = await collect('s3://trace-bucket/traces', s3Env(fake.endpoint));
    assert.equal(lastLine(round.stdout), expected);
  }
  assert.equal(langfuse.posted.length, 1_050);
  assert.ok(fake.requests.every((request) => request.startsWith('GET ')));
});

test('an expired sign-in has an exit code of its own', async (t) => {
  const { collect } = await setUp();
  const fake = await startFakeS3(t);
  await signIn('old');
  fake.expiredKeyIds.add('old');
  const round = await collect('s3://trace-bucket/traces', s3Env(fake.endpoint));
  assert.equal(round.exitCode, 3);
  assert.equal(round.stderr, `The sign-in for the trace storage s3://trace-bucket/traces/ at ${fake.endpoint} is missing or has expired; sign in again.\n`);
});

// ── --watch ──────────────────────────────────────────────────────────────────

async function until(condition: () => boolean): Promise<void> {
  const deadline = performance.now() + 20_000;
  while (!condition()) {
    assert.ok(performance.now() < deadline, 'it did not happen in time');
    await wait(5);
  }
}

test('--watch says each lasting state once, catches up when it has passed, and ends on Ctrl-C', async (t) => {
  const { langfuse, send, env } = await setUp();
  const fake = await startFakeS3(t);
  await signIn('old');
  fake.expiredKeyIds.add('old');
  let langfuseIsOn = false;
  langfuse.answer = () => (langfuseIsOn ? new Response('{}') : new Response('', { status: 503 }));
  const addFile = () => fake.objects.set(`trace-bucket/traces/${newTraceFileName(new Date())}`, Buffer.from(traceFileBytes()));
  addFile();

  let output = '';
  const write = { write: (text: string) => (output += text) };
  let interrupt: (signal: InterruptSignal) => void = () => assert.fail();
  const ended = runTrackingCollectCommand(
    ['s3://trace-bucket/traces', '--watch'],
    { stdout: write, stderr: write },
    { env: { ...env, ...s3Env(fake.endpoint) }, fetch: send, onInterrupt: (listener) => ((interrupt = listener), () => {}) },
    { watchEveryMs: 2 },
  );
  await until(() => fake.requests.length >= 5);
  await signIn('new');
  await until(() => langfuse.posted.length >= 5);
  langfuseIsOn = true;
  await until(() => output.includes('Loaded 1 new'));
  addFile();
  await until(() => output.split('Loaded 1 new').length === 3);
  interrupt('SIGINT');
  assert.equal(await ended, 0);

  const place = `s3://trace-bucket/traces/ at ${fake.endpoint}`;
  assert.deepEqual(output.trimEnd().split('\n').slice(2), [
    'Looking for new traces every minute; press Ctrl-C to end.',
    `The sign-in for the trace storage ${place} is missing or has expired; sign in again. Trying again every minute.`,
    'Langfuse at http://localhost:3000 cannot take traces right now (HTTP 503). Trying again every minute.',
    'Loaded 1 new trace file.',
    'Loaded 1 new trace file.',
  ]);
});

test('Ctrl-C lets the file being sent finish and be remembered, and begins no other', async () => {
  const { traces, stateFolder, langfuse, send, env, save, collect } = await setUp();
  await save(nameAt('2026-01-01T00:00:00Z'));
  await save(nameAt('2026-01-02T00:00:00Z'));
  let interrupt: (signal: InterruptSignal) => void = () => assert.fail();
  langfuse.answer = async () => {
    interrupt('SIGINT');
    await wait(20);
    return new Response('{}');
  };
  const silent = { write: () => {} };
  const onInterrupt = (listener: typeof interrupt) => ((interrupt = listener), () => {});
  assert.equal(await runTrackingCollectCommand([traces], { stdout: silent, stderr: silent }, { env, fetch: send, onInterrupt }), 130);
  assert.equal(langfuse.posted.length, 1);
  assert.equal((await readdir(stateFolder)).length, 1, 'the lock is gone');
  langfuse.answer = () => new Response('{}');
  assert.equal(lastLine((await collect()).stdout), 'Loaded 1 new trace file.');
});

// ── The list and its lock ────────────────────────────────────────────────────

test('killed between sending and remembering: that one file is sent twice, the others once', { timeout: 60_000 }, async (t) => {
  const { traces, stateFolder, langfuse, env, save, collect } = await setUp();
  await save(nameAt('2026-01-01T00:00:00Z'));
  await save(nameAt('2026-01-02T00:00:00Z'));
  // Langfuse answers the second file, and the process dies before it can write that down.
  const script = join(scratch, 'killed.mjs');
  await writeFile(script, `
import { runTrackingCollectCommand } from ${JSON.stringify(new URL('./tracking-collect-command.ts', import.meta.url).href)};
let sent = 0;
const answer = async () => {
  sent += 1;
  if (sent === 2) process.kill(process.pid, 'SIGKILL');
  return new Response('{}');
};
await runTrackingCollectCommand([process.argv[2]], process, { env: ${JSON.stringify(env)}, fetch: answer });
`);
  const child = spawn(process.execPath, [script, traces], { stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  assert.deepEqual(await once(child, 'exit'), [null, 'SIGKILL']);

  const lockName = (await readdir(stateFolder)).find((name) => name.endsWith('.lock'));
  assert.ok(lockName !== undefined);
  const lockPath = join(stateFolder, lockName);
  const refused = await collect();
  assert.equal(refused.exitCode, 1);
  assert.equal(refused.stderr, `Another collector is loading these traces into this server (${lockPath} exists); wait for it to end, or delete that file if no collector is running.\n`);
  await rm(lockPath);
  assert.equal(lastLine((await collect()).stdout), 'Loaded 1 new trace file.');
  assert.equal(lastLine((await collect()).stdout), 'Loaded 0 new trace files.');
  assert.equal(langfuse.posted.length, 1);
});

test('a damaged list is not taken for an empty one, and another server has a list of its own', async () => {
  const { traces, stateFolder, langfuse, save, collect } = await setUp();
  await save(nameAt('2026-01-01T00:00:00Z'));
  await collect();
  await collect(traces, { LANGFUSE_BASE_URL: 'http://localhost:4000' });
  assert.equal(langfuse.posted.length, 2);
  for (const listName of await readdir(stateFolder)) {
    await writeFile(join(stateFolder, listName), '{"version":1,');
  }
  const refused = await collect();
  assert.equal(refused.exitCode, 1);
  assert.match(refused.stderr, /^Cannot use the list of loaded traces .* \(it is damaged\)\. If you delete it, every trace still in the storage is loaded once more\.\n$/);
  assert.equal(langfuse.posted.length, 2);
});

test('a list that cannot be written stops the collector before anything is sent', async () => {
  const { stateFolder, langfuse, save, collect } = await setUp();
  await save(nameAt('2026-01-01T00:00:00Z'));
  await collect();
  const listPath = join(stateFolder, (await readdir(stateFolder))[0]!);
  await rm(listPath);
  await mkdir(listPath);
  await save(nameAt('2026-01-02T00:00:00Z'));
  const refused = await collect();
  assert.equal(refused.exitCode, 1);
  assert.equal(langfuse.posted.length, 1);
});

// ── Settings ─────────────────────────────────────────────────────────────────

test('settings that cannot work are one sentence, and nothing is read or sent', async () => {
  const { langfuse, save, collect } = await setUp();
  await save(nameAt('2026-01-01T00:00:00Z'));
  for (const [env, sentence] of [
    [{ DO_NOT_TRACK: '1' }, 'Tracking is turned off, so no traces are collected.'],
    [{ HOME: '' }, 'Cannot tell whether you turned tracking off: neither HOME nor XDG_CONFIG_HOME names a folder by its full path. Set HOME and run again.'],
    [
      { BRIEFRENDER_TRACKING: 'off' },
      'BRIEFRENDER_TRACKING is no longer used: unset it to keep tracking on, or turn tracking off for good with: npm run cli -- tracking off',
    ],
    [{ LANGFUSE_PUBLIC_KEY: '', LANGFUSE_SECRET_KEY: '' }, 'No keys for Langfuse are set; set LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY to those of your project.'],
    [
      { LANGFUSE_BASE_URL: 'https://cloud.langfuse.com' },
      "LANGFUSE_BASE_URL points at Langfuse's cloud, not at a server of your own. Use your own server's address, or set BRIEFRENDER_TRACING_ALLOW_CLOUD=1 to send traces to the cloud on purpose.",
    ],
  ] as const) {
    const refused = await collect(undefined, env as Record<string, string>);
    assert.deepEqual(refused, { exitCode: 1, stdout: '', stderr: `${sentence}\n` });
  }
  const usage = await collect('');
  assert.deepEqual([usage.exitCode, usage.stderr], [2, `${TRACKING_COLLECT_USAGE_LINE}\n`]);
  assert.equal((await collect('ftp://example.com/x')).exitCode, 1);
  assert.equal(langfuse.posted.length, 0);
});

test('the stored choice counts: after "off", or in a damaged file, nothing is read, sent or created', async () => {
  const { stateFolder, langfuse, env, save, collect } = await setUp();
  await save(nameAt('2026-01-01T00:00:00Z'));
  const settingsFolder = join(env.HOME!, '.config', 'briefrender');
  await mkdir(settingsFolder, { recursive: true });
  for (const [settings, sentence] of [
    ['{"tracking": "off"}', /^Tracking is turned off, so no traces are collected\.\n$/],
    ['{"tracking": "of', /^Cannot tell whether you turned tracking off: .* is not a JSON object\. .*\n$/],
  ] as const) {
    await writeFile(join(settingsFolder, 'settings.json'), settings);
    const refused = await collect();
    assert.deepEqual([refused.exitCode, refused.stdout], [1, '']);
    assert.match(refused.stderr, sentence);
  }
  assert.equal(langfuse.posted.length, 0);
  await assert.rejects(readdir(stateFolder), { code: 'ENOENT' });
});

test('without XDG_STATE_HOME the list is kept in the home folder that HOME names', async () => {
  const { env, save, collect } = await setUp();
  await save(nameAt('2026-01-01T00:00:00Z'));
  assert.equal((await collect(undefined, { XDG_STATE_HOME: '' })).exitCode, 0);
  const names = await readdir(join(env.HOME!, '.local', 'state', 'briefrender', 'trace-collector'));
  assert.equal(names.filter((name) => name.endsWith('.json')).length, 1);
});

test('--watch ends when tracking is turned off while it runs', async () => {
  const { traces, langfuse, env, save, send } = await setUp();
  let stderr = '';
  const io = { stdout: { write: () => {} }, stderr: { write: (text: string) => (stderr += text) } };
  const ended = runTrackingCollectCommand([traces, '--watch'], io, { env, fetch: send }, { watchEveryMs: 2 });
  await save(nameAt('2026-01-01T00:00:00Z'));
  await until(() => langfuse.posted.length === 1);
  await runCli(['tracking', 'off'], io, { env, fetch: send });
  assert.equal(await ended, 1);
  assert.equal(stderr, 'Tracking is turned off, so no traces are collected.\n');
});

async function startServer(t: TestContext): Promise<{ address: string; bodies: Buffer[] }> {
  const bodies: Buffer[] = [];
  const server = createServer(async (request, response) => {
    bodies.push(Buffer.concat(await request.toArray()));
    response.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, bodies };
}

test('through the real fetch, the bytes that arrive are those of the file; the place may come from the environment', async (t) => {
  const { traces, env, save } = await setUp();
  const { address, bodies } = await startServer(t);
  await save(nameAt('2026-01-01T00:00:00Z'));
  const silent = { write: () => {} };
  const fullEnv = { ...env, LANGFUSE_BASE_URL: address, BRIEFRENDER_TRACE_STORE: traces };
  assert.equal(await runTrackingCollectCommand([], { stdout: silent, stderr: silent }, { env: fullEnv, fetch }), 0);
  assert.deepEqual(bodies, [Buffer.from(traceFileBytes())]);
});
