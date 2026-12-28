// What a paid voice run adds to a trace, and that the run itself is the same whatever tracking
// does. ElevenLabs is a fake here, the keys are made up, and nothing leaves this machine.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { ReadableSpan } from '@opentelemetry/sdk-trace-node';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { FAKE_KEY, fakeElevenLabs, neverAnswers, speechReply, toneMp3 } from '../../media-executor/src/testing/fake-elevenlabs.ts';
import type { FakeElevenLabs, RecordedRequest } from '../../media-executor/src/testing/fake-elevenlabs.ts';
import { writeMarkerJob } from '../../media-executor/src/testing/marker-job.ts';
import type { PlanTrace } from '../../orchestrator/gateway/langfuse-run.ts';
import { flushTracing } from '../../orchestrator/gateway/langfuse-setup.ts';
import { MemoryTraceExporter } from '../../orchestrator/gateway/testing/memory-trace-exporter.ts';
import { runCli } from './cli.ts';
import { rememberDraft } from './draft-record.ts';
import type { InterruptSignal, PlanEnvironment } from './plan-command.ts';
import { TRACE_SESSION_FILE } from './trace-session.ts';
import { voiceFacts } from './voice-recording.ts';

const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url));
const REFUSE_LANGFUSE = new URL('../../orchestrator/gateway/testing/refuse-langfuse.ts', import.meta.url).href;
const KEYS = { LANGFUSE_PUBLIC_KEY: 'public-not-real', LANGFUSE_SECRET_KEY: 'secret-not-real' };
// The free stand-in wrote the plan, but the voice is paid for.
const PLAN_TRACE: PlanTrace = {
  environment: 'stand-in',
  sessionId: '6f1c1f5e-0f0e-4f53-9d0c-0b7a1f6d2c11',
  traceId: '0af7651916cd43dd8448eb211c80319c',
  rootSpanId: 'b7ad6b7169203331',
  prompts: [],
};

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-voice-recording-'));
after(() => rm(scratch, { recursive: true, force: true }));
const HOME = join(scratch, 'home');
const HOME_OFF = join(scratch, 'home-off');
const HOME_DAMAGED = join(scratch, 'home-damaged');
await mkdir(HOME);
for (const [home, settings] of [[HOME_OFF, '{"tracking":"off"}'], [HOME_DAMAGED, '{"tracking"']] as const) {
  await mkdir(join(home, '.config', 'briefrender'), { recursive: true });
  await writeFile(join(home, '.config', 'briefrender', 'settings.json'), settings);
}
const TRACED = { HOME, ...KEYS };
const markerJob = join(scratch, 'marker');
await writeMarkerJob(markerJob);
const mp3 = await toneMp3(2);
const goodReply = (request: RecordedRequest): Response => new Response(JSON.stringify(speechReply(request.text, mp3, 2)), { headers: { 'character-cost': '7' } });

let copyCount = 0;
async function freshJob({ drafted }: { drafted: boolean }): Promise<string> {
  copyCount += 1;
  const folder = join(scratch, `copy-${copyCount}`);
  await cp(markerJob, folder, { recursive: true });
  if (drafted) {
    await rememberDraft(folder, parseVideoPlan(JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8'))), PLAN_TRACE);
  }
  return folder;
}

const voiceArgv = (folder: string, ...flags: string[]) => ['voice', folder, '--driver', 'elevenlabs', '--voice', 'voice123', ...flags];

async function run(argv: string[], env: Record<string, string>, service: FakeElevenLabs, onInterrupt?: PlanEnvironment['onInterrupt']) {
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const traceExporter = new MemoryTraceExporter();
  const exitCode = await runCli(argv, io, { env: { ELEVENLABS_API_KEY: FAKE_KEY, ...env }, fetch: service.fetch, traceExporter, onInterrupt });
  assert.equal(await flushTracing(), null);
  return { exitCode, stdout, stderr, spans: traceExporter.getFinishedSpans() };
}

async function digestFor(folder: string): Promise<string> {
  const preview = await run(voiceArgv(folder), { HOME: HOME_OFF }, fakeElevenLabs(goodReply));
  return /--confirm-cost ([0-9a-f]{64})\n/.exec(preview.stdout)?.[1] ?? assert.fail(preview.stdout + preview.stderr);
}

async function paid(folder: string, env: Record<string, string>, service = fakeElevenLabs(goodReply), onInterrupt?: PlanEnvironment['onInterrupt']) {
  return run(voiceArgv(folder, '--confirm-cost', await digestFor(folder)), env, service, onInterrupt);
}

function metadataOf(span: ReadableSpan | undefined): Record<string, unknown> {
  assert.ok(span !== undefined);
  const prefix = 'langfuse.observation.metadata.';
  const entries = Object.entries(span.attributes).filter(([name]) => name.startsWith(prefix));
  return Object.fromEntries(entries.map(([name, value]) => [name.slice(prefix.length), JSON.parse(String(value))]));
}

const runSpan = (spans: ReadableSpan[]) => spans.find((span) => span.name === 'briefrender.voice');
const requestSpans = (spans: ReadableSpan[]) => spans.filter((span) => span.name === 'briefrender.voice_request');
const outcomes = (spans: ReadableSpan[]) => [metadataOf(runSpan(spans)).outcome, requestSpans(spans).map((span) => metadataOf(span).outcome)];

function totalCost(spans: ReadableSpan[]): number {
  const costs = spans.flatMap((span) => span.attributes['langfuse.observation.cost_details'] ?? []);
  const sum = costs.reduce<number>((total, cost) => total + JSON.parse(String(cost)).total, 0);
  // Adding fractions leaves an error in the last digits.
  return Number(sum.toFixed(10));
}

const readCost = async (folder: string): Promise<any> => JSON.parse(await readFile(join(folder, 'voice-cost.json'), 'utf8'));

test('a paid run joins the trace of the plan run, with the cost of voice-cost.json, and is otherwise the same command', async () => {
  const folder = await freshJob({ drafted: true });
  const untracedFolder = await freshJob({ drafted: true });
  const traced = await paid(folder, TRACED);
  const untraced = await paid(untracedFolder, { HOME: HOME_OFF, ...KEYS });
  assert.equal(untraced.spans.length, 0);

  const span = runSpan(traced.spans);
  assert.equal(span?.spanContext().traceId, PLAN_TRACE.traceId);
  assert.equal(span?.parentSpanContext?.spanId, PLAN_TRACE.rootSpanId);
  assert.deepEqual(outcomes(traced.spans), ['ok', ['saved', 'saved']]);
  assert.equal(totalCost(traced.spans), (await readCost(folder)).cost_of_saved_clips_usd);
  for (const { attributes } of traced.spans) {
    assert.equal(attributes['session.id'], PLAN_TRACE.sessionId);
    assert.equal(attributes['langfuse.environment'], 'paid');
  }
  assert.deepEqual(requestSpans(traced.spans).map((request) => metadataOf(request).reported_character_cost), [7, 7]);

  const line = 'Adding the cost of this voice run, and no text, to the trace of its plan run at http://localhost:3000. To turn tracking off, run: npm run cli -- tracking off\n';
  assert.equal(traced.stdout, untraced.stdout.replaceAll(untracedFolder, folder) + line);
  assert.deepEqual([traced.exitCode, traced.stderr], [0, '']);
  assert.deepEqual(await readCost(folder), await readCost(untracedFolder));
  assert.ok(!existsSync(join(folder, TRACE_SESSION_FILE)));
});

test("under the plan run of an experiment, every record carries that run's labels", async () => {
  const folder = await freshJob({ drafted: false });
  const experimentAttempt = {
    experiment_id: PLAN_TRACE.sessionId,
    variant: 'candidate',
    case_id: 'markers',
    case_version: 1,
    case_sha256: 'ab'.repeat(32),
    attempt: 2,
    kind: 'real',
  } as const;
  const plan = parseVideoPlan(JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8')));
  await rememberDraft(folder, plan, { ...PLAN_TRACE, experimentAttempt });
  const { exitCode, spans } = await paid(folder, TRACED);
  assert.equal(exitCode, 0);
  assert.equal(spans.length, 3);
  for (const { attributes } of spans) {
    assert.equal(attributes['langfuse.trace.metadata.variant'], '"candidate"');
    assert.equal(attributes['langfuse.trace.metadata.attempt'], '2');
  }
});

test('without a recorded plan run it is a trace of its own, in the session of the folder', async () => {
  const folder = await freshJob({ drafted: false });
  const { spans, stdout } = await paid(folder, TRACED);
  assert.equal(runSpan(spans)?.parentSpanContext, undefined);
  assert.equal(requestSpans(spans).length, 2);
  assert.ok(stdout.includes('no text, to a trace of its own at http://localhost:3000. '), stdout);
  const { session_id: sessionId } = JSON.parse(await readFile(join(folder, TRACE_SESSION_FILE), 'utf8'));
  assert.ok(spans.every((span) => span.attributes['session.id'] === sessionId));
});

test('with only a trace storage set, the cost is saved there', async () => {
  const folder = await freshJob({ drafted: true });
  const store = join(scratch, 'store');
  const { spans, stdout } = await paid(folder, { HOME, BRIEFRENDER_TRACE_STORE: store });
  assert.equal(spans.length, 3);
  assert.ok(stdout.includes(`no text, for the trace of its plan run, to ${store}. `), stdout);
});

test('only what was sent now is recorded: no preview, no saved clip, no free voice, no refused approval', async () => {
  const folder = await freshJob({ drafted: true });
  const service = fakeElevenLabs((request, index) => (index === 0 ? goodReply(request) : new Response('', { status: 401 })));
  assert.deepEqual(outcomes((await paid(folder, TRACED, service)).spans), ['failed', ['saved', 'refused']]);

  const digest = await digestFor(folder);
  const rest = await run(voiceArgv(folder, '--confirm-cost', digest), TRACED, fakeElevenLabs(goodReply));
  assert.deepEqual(outcomes(rest.spans), ['ok', ['saved']]);

  const others = [
    voiceArgv(folder),
    voiceArgv(folder, '--confirm-cost', digest),
    ['voice', folder, '--driver', 'silence'],
    voiceArgv(await freshJob({ drafted: true })),
    voiceArgv(await freshJob({ drafted: true }), '--confirm-cost', digest),
  ];
  for (const argv of others) {
    const other = await run(argv, TRACED, fakeElevenLabs(goodReply));
    assert.equal(other.spans.length, 0, argv.join(' '));
    assert.doesNotMatch(other.stdout + other.stderr, /track|trace/i);
  }
});

test('a run that failed, was interrupted or met a broken disk records what may have been billed', async () => {
  const failed = await paid(await freshJob({ drafted: true }), TRACED, fakeElevenLabs((request, index) => (index === 0 ? goodReply(request) : new Response('', { status: 500 }))));
  assert.equal(failed.exitCode, 1);
  assert.deepEqual(outcomes(failed.spans), ['failed', ['saved', 'uncertain']]);
  // 49 characters were saved, and the 39 of the second request are in doubt.
  assert.equal(totalCost(failed.spans), 0.00392);
  assert.equal(metadataOf(runSpan(failed.spans)).possible_further_cost_usd, 0.00312);

  let fire: (signal: InterruptSignal) => void = () => {};
  const onInterrupt: PlanEnvironment['onInterrupt'] = (listener) => {
    fire = listener;
    return () => (fire = () => {});
  };
  const interrupted = await paid(await freshJob({ drafted: true }), TRACED, fakeElevenLabs((request) => {
    fire('SIGINT');
    return goodReply(request);
  }), onInterrupt);
  assert.equal(interrupted.exitCode, 130);
  assert.deepEqual(outcomes(interrupted.spans), ['interrupted', ['saved']]);

  const folder = await freshJob({ drafted: true });
  const brokenDisk = await paid(folder, TRACED, fakeElevenLabs(async () => {
    await rm(join(folder, 'voice-cost.json'));
    await mkdir(join(folder, 'voice-cost.json'));
    return new Response('', { status: 500 });
  }));
  assert.equal(brokenDisk.exitCode, 1);
  assert.match(brokenDisk.stderr, /Cannot write to the job folder/);
  assert.deepEqual(outcomes(brokenDisk.spans), ['failed', ['uncertain']]);
});

test('a plan run that replaces the draft meanwhile does not get the cost of the other plan', async () => {
  const folder = await freshJob({ drafted: true });
  const plan = parseVideoPlan(JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8')));
  const { spans } = await paid(folder, TRACED, fakeElevenLabs(async (request) => {
    await rememberDraft(folder, plan, { ...PLAN_TRACE, traceId: '1af7651916cd43dd8448eb211c80319c' });
    return goodReply(request);
  }));
  assert.equal(runSpan(spans)?.spanContext().traceId, PLAN_TRACE.traceId);
});

test('a request that never left is not counted, and one without a dealt-with answer is uncertain', () => {
  const [start, end] = [new Date(0), new Date(5_000)];
  const record = { sceneId: 'scn_01', characters: 10, reason: null, reportedCharacterCost: null, sentAt: start, endedAt: null };
  const facts = voiceFacts({
    preview: { voice: 'v', model: 'eleven_v3', usdPer1000Characters: 0.08, requests: 3, characters: 30, maxCostUsd: 0.0024, digest: '', scenes: [] },
    outcome: 'failed',
    startedAt: start,
    endedAt: end,
    records: [
      { ...record, outcome: 'waiting' },
      { ...record, outcome: 'waiting', sentAt: null },
      { ...record, outcome: 'not_sent', sentAt: null },
    ],
  });
  assert.deepEqual(facts.requests, [{ outcome: 'uncertain', characters: 10, reportedCharacterCost: null, sentAt: start, endedAt: end }]);
});

// ── The real program, in a process of its own ────────────────────────────────

// Loaded before main.ts. Its fetch answers like the fake above, `delayMs` after it was asked.
const mp3Path = join(scratch, 'tone.mp3');
await writeFile(mp3Path, mp3);
// With `crashAfterwards`, the first line about the cost fails as an error in the program would.
async function fakeFetchModule(delayMs: number, crashAfterwards: boolean): Promise<string> {
  const path = join(scratch, `fake-fetch-${delayMs}-${crashAfterwards}.ts`);
  const fakeModule = new URL('../../media-executor/src/testing/fake-elevenlabs.ts', import.meta.url).href;
  await writeFile(path, `
    import { readFileSync } from 'node:fs';
    import { fakeElevenLabs, speechReply } from ${JSON.stringify(fakeModule)};
    const mp3 = readFileSync(${JSON.stringify(mp3Path)});
    globalThis.fetch = fakeElevenLabs(async ({ text }) => {
      process.stderr.write('[asked]');
      await new Promise((resolve) => setTimeout(resolve, ${delayMs}));
      return new Response(JSON.stringify(speechReply(text, mp3, 2)));
    }).fetch;
    const write = process.stdout.write;
    process.stdout.write = function (text, ...others) {
      if (${crashAfterwards} && String(text).startsWith('Cost at')) throw new TypeError('made up');
      return write.call(process.stdout, text, ...others);
    };
  `);
  return path;
}

async function startProgram(t: TestContext, argv: string[], env: Record<string, string>, { delayMs = 0, refuseLibraries = false, crashAfterwards = false } = {}) {
  const imports = ['--import', await fakeFetchModule(delayMs, crashAfterwards), ...(refuseLibraries ? ['--import', REFUSE_LANGFUSE] : [])];
  // A test machine at AWS (some of GitHub's are) would otherwise tell the program its region.
  const child = spawn(process.execPath, [...imports, MAIN, ...argv], { env: { PATH: process.env.PATH, AWS_EC2_METADATA_DISABLED: 'true', ELEVENLABS_API_KEY: FAKE_KEY, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill('SIGKILL'));
  const printed = { stdout: '', stderr: '' };
  child.stdout.setEncoding('utf8').on('data', (text: string) => (printed.stdout += text));
  child.stderr.setEncoding('utf8').on('data', (text: string) => (printed.stderr += text));
  const closed = once(child, 'close') as Promise<[number | null, NodeJS.Signals | null]>;
  const ended = async () => {
    const [exitCode, signal] = await closed;
    return { exitCode, signal, stdout: printed.stdout, stderr: printed.stderr.replaceAll('[asked]', '') };
  };
  return { child, printed, ended };
}

async function startServer(t: TestContext, answer: RequestListener): Promise<string> {
  const server = createServer(answer);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test('tracking that is off, refused, broken or down changes neither exit code nor files', { timeout: 120_000 }, async (t) => {
  const cases: [Record<string, string>, boolean, RegExp][] = [
    [{ HOME: HOME_OFF, ...KEYS }, true, /^$/],
    [{ ...TRACED, DO_NOT_TRACK: '1' }, true, /^$/],
    [{ HOME }, true, /^$/],
    [{ HOME: HOME_DAMAGED, ...KEYS }, true, /^This voice run is not recorded\. Cannot tell whether you turned tracking off: [^\n]+\n$/],
    [{ ...TRACED, LANGFUSE_BASE_URL: 'https://cloud.langfuse.com' }, true, /^This voice run is not recorded\. [^\n]*cloud[^\n]+\n$/],
    [TRACED, true, /^This voice run is not recorded: tracing could not be started\.\n$/],
    [{ HOME, BRIEFRENDER_TRACE_STORE: 's3://my-bucket/traces' }, false, /^This voice run is not recorded\. No region is set for the trace storage; [^\n]+\n$/],
    // Port 9 of this machine: nothing listens there.
    [{ ...TRACED, LANGFUSE_BASE_URL: 'http://127.0.0.1:9' }, false, /^The cost of this voice run is missing from the trace: its records could not be sent to http:\/\/127\.0\.0\.1:9 \(the server could not be reached\)\. The voice run itself is not affected\.\n$/],
  ];
  for (const [env, refuseLibraries, expected] of cases) {
    const folder = await freshJob({ drafted: true });
    const program = await startProgram(t, voiceArgv(folder, '--confirm-cost', await digestFor(folder)), env, { refuseLibraries });
    const { exitCode, stderr } = await program.ended();
    assert.equal(exitCode, 0, stderr);
    assert.match(stderr, expected);
    assert.equal((await readCost(folder)).outcome, 'ok');
    assert.ok(existsSync(join(folder, 'voice.json')));
  }
});

test('Ctrl-C while the cost is sent ends the wait, not the exit code', { timeout: 60_000 }, async (t) => {
  let arrived = () => {};
  const hasArrived = new Promise<void>((resolve) => (arrived = resolve));
  const address = await startServer(t, () => arrived());
  const folder = await freshJob({ drafted: true });
  const program = await startProgram(t, voiceArgv(folder, '--confirm-cost', await digestFor(folder)), { ...TRACED, LANGFUSE_BASE_URL: address });
  await hasArrived;
  const signalledAt = Date.now();
  program.child.kill('SIGINT');
  const { exitCode, signal, stderr } = await program.ended();
  assert.deepEqual([exitCode, signal], [0, null]);
  assert.equal(stderr, 'Stopped waiting for the cost to be sent or saved, so it may be missing from the trace. The command itself had finished.\n');
  assert.ok(Date.now() - signalledAt < 3_000);
});

test('after Ctrl-C during the paid run, what was sent is still recorded, and the exit code is the same', { timeout: 60_000 }, async (t) => {
  let received = '';
  const address = await startServer(t, (request, response) => {
    request.setEncoding('utf8').on('data', (text: string) => (received += text)).on('end', () => response.end('{}'));
  });
  const folder = await freshJob({ drafted: true });
  const program = await startProgram(t, voiceArgv(folder, '--confirm-cost', await digestFor(folder)), { ...TRACED, LANGFUSE_BASE_URL: address }, { delayMs: 500 });
  while (!program.printed.stderr.includes('[asked]')) {
    await once(program.child.stderr, 'data');
  }
  program.child.kill('SIGINT');
  const { exitCode, signal } = await program.ended();
  assert.deepEqual([exitCode, signal], [130, null]);
  assert.deepEqual((await readCost(folder)).requests.map((request: any) => request.outcome), ['saved']);
  const spans = JSON.parse(received).resourceSpans.flatMap((resource: any) => resource.scopeSpans).flatMap((scope: any) => scope.spans);
  assert.deepEqual(spans.map((span: any) => span.name).sort(), ['briefrender.voice', 'briefrender.voice_request']);
  assert.ok(received.includes('interrupted'));
});

// The attributes of every saved span, by name.
async function savedSpans(store: string): Promise<{ name: string; attributes: Map<string, any> }[]> {
  const spans: { name: string; attributes: Map<string, any> }[] = [];
  for (const file of await readdir(store)) {
    const { resourceSpans } = JSON.parse(await readFile(join(store, file), 'utf8'));
    for (const span of resourceSpans.flatMap((resource: any) => resource.scopeSpans).flatMap((scope: any) => scope.spans)) {
      spans.push({ name: span.name, attributes: new Map(span.attributes.map(({ key, value }: any) => [key, value.stringValue])) });
    }
  }
  return spans;
}

test('an unexpected error after the requests does not lose the cost', { timeout: 60_000 }, async (t) => {
  const folder = await freshJob({ drafted: true });
  const store = join(scratch, 'store-crash');
  const program = await startProgram(t, voiceArgv(folder, '--confirm-cost', await digestFor(folder)), { HOME, BRIEFRENDER_TRACE_STORE: store }, { crashAfterwards: true });
  const { exitCode, stderr } = await program.ended();
  assert.equal(exitCode, 1);
  assert.match(stderr, /TypeError: made up/);
  const names = (await savedSpans(store)).map((span) => span.name);
  assert.deepEqual(names.sort(), ['briefrender.voice', 'briefrender.voice_request', 'briefrender.voice_request']);
});

test('the version of the code is the one from before the requests', { timeout: 60_000 }, async (t) => {
  const folder = await freshJob({ drafted: true });
  const store = join(scratch, 'store-version');
  const programs = join(scratch, 'programs');
  await mkdir(programs);
  // Names another commit once the run has written its first file.
  const [before, afterwards] = ['a'.repeat(40), 'b'.repeat(40)];
  const git = `#!/bin/sh\nif [ -e '${join(folder, 'voice-cost.json')}' ]; then echo '# branch.oid ${afterwards}'; else echo '# branch.oid ${before}'; fi\n`;
  await writeFile(join(programs, 'git'), git, { mode: 0o755 });
  const env = { HOME, BRIEFRENDER_TRACE_STORE: store, PATH: `${programs}:${process.env.PATH}` };
  const program = await startProgram(t, voiceArgv(folder, '--confirm-cost', await digestFor(folder)), env);
  const { exitCode, stderr } = await program.ended();
  assert.equal(exitCode, 0, stderr);
  const versions = (await savedSpans(store)).map((span) => span.attributes.get('langfuse.version'));
  assert.deepEqual(versions, [before, before, before]);
});

test('a reply that never came is recorded as uncertain', async () => {
  const folder = await freshJob({ drafted: true });
  const service = fakeElevenLabs((request) => {
    setTimeout(() => request.init.signal?.dispatchEvent(new Event('abort')), 10);
    return neverAnswers(request);
  });
  assert.deepEqual(outcomes((await paid(folder, TRACED, service)).spans), ['failed', ['uncertain']]);
});
