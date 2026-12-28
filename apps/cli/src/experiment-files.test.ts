// The two files that connect a `plan` run with an experiment's runner: the labels it reads and the
// trace id it hands back. Only the free stand-in and a fake provider are used.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { readInputDeck } from '../../orchestrator/director/testing/reference-runs.ts';
import { flushTracing } from '../../orchestrator/gateway/langfuse-setup.ts';
import { createFakeAnthropicFetch } from '../../orchestrator/gateway/testing/fake-anthropic.ts';
import { MemoryTraceExporter } from '../../orchestrator/gateway/testing/memory-trace-exporter.ts';
import { runCli } from './cli.ts';
import { EXPERIMENT_ATTEMPT_FILE, TRACE_WRITTEN_FILE, readExperimentAttempt } from './experiment-files.ts';
import type { InterruptSignal, PlanEnvironment } from './plan-command.ts';
import { TRACE_SESSION_FILE } from './trace-session.ts';

const EXPERIMENT_ID = '6f1c1f5e-0f0e-4f53-9d0c-0b7a1f6d2c11';
const OTHER_ID = '0b0c8f0e-5a55-4d0e-8a63-6c1f1b7f3a22';
const REHEARSAL = {
  experiment_id: EXPERIMENT_ID,
  variant: 'baseline',
  case_id: 'charts/three-series:1.0',
  case_version: 1,
  case_sha256: 'ab'.repeat(32),
  attempt: 1,
  kind: 'rehearsal',
};
const REAL = { ...REHEARSAL, kind: 'real' };
const TRACED = { LANGFUSE_PUBLIC_KEY: 'public-not-real', LANGFUSE_SECRET_KEY: 'secret-not-real' };
const UNTRACED = { DO_NOT_TRACK: '1' };
const PAID = { ANTHROPIC_API_KEY: 'test-key-not-real' };
const OLD_TRACE_ID = 'c'.repeat(32);

async function deckFolder(t: TestContext, attempt?: unknown): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-experiment-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, 'deck.json'), JSON.stringify(await readInputDeck('charts')));
  if (attempt !== undefined) {
    await writeFile(join(folder, EXPERIMENT_ATTEMPT_FILE), typeof attempt === 'string' ? attempt : JSON.stringify(attempt));
  }
  return folder;
}

const refusingFetch: typeof fetch = async () => {
  throw new Error('this test must not send any request');
};

async function run(argv: string[], env: Record<string, string>, more: Partial<PlanEnvironment> = {}) {
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const traceExporter = new MemoryTraceExporter();
  const home = await mkdtemp(join(tmpdir(), 'briefrender-experiment-home-'));
  try {
    const exitCode = await runCli(argv, io, { env: { HOME: home, ...env }, fetch: refusingFetch, traceExporter, ...more });
    await flushTracing();
    return { exitCode, stdout, stderr, spans: traceExporter.getFinishedSpans() };
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

const standIn = (folder: string, env: Record<string, string> = TRACED) => run(['plan', folder, '--stand-in'], env);

async function digestOf(folder: string): Promise<string> {
  const { stdout } = await run(['plan', folder, '--preview'], UNTRACED);
  return /^Digest: ([0-9a-f]{64})$/m.exec(stdout)?.[1] ?? assert.fail(stdout);
}

async function paid(folder: string, more: Partial<PlanEnvironment>) {
  return run(['plan', folder, '--confirm-cost', await digestOf(folder)], { ...TRACED, ...PAID }, more);
}

const readJson = async (folder: string, name: string) => JSON.parse(await readFile(join(folder, name), 'utf8'));

function traceIdOf(spans: Awaited<ReturnType<typeof run>>['spans']): string {
  const traceIds = [...new Set(spans.map((span) => span.spanContext().traceId))];
  assert.equal(traceIds.length, 1);
  return traceIds[0]!;
}

// ── Reading the attempt ──────────────────────────────────────────────────────

test('no file is no attempt, and a good file is read as it is', async (t) => {
  assert.deepEqual(await readExperimentAttempt(await deckFolder(t)), { kind: 'none' });
  for (const attempt of [REHEARSAL, { ...REAL, variant: 'candidate', case_id: 'a'.repeat(80), attempt: 100 }]) {
    assert.deepEqual(await readExperimentAttempt(await deckFolder(t, attempt)), { kind: 'attempt', attempt });
  }
});

const { variant: _variant, ...WITHOUT_VARIANT } = REHEARSAL;

for (const [name, content] of [
  ['empty', ''],
  ['cut short', '{"experiment_id":'],
  ['a list', [REHEARSAL]],
  ['nested very deeply', '['.repeat(1_900)],
  ['with an extra field', { ...REHEARSAL, note: 'Secret' }],
  ['with a field missing', WITHOUT_VARIANT],
  ['with an id that is not random', { ...REHEARSAL, experiment_id: '6f1c1f5e-0f0e-11ee-9d0c-0b7a1f6d2c11' }],
  ['with another variant', { ...REHEARSAL, variant: 'control' }],
  ['with a sentence as the case id', { ...REHEARSAL, case_id: 'Secret words' }],
  ['with a line break after the case id', { ...REHEARSAL, case_id: 'charts\n' }],
  ['with a case id that is too long', { ...REHEARSAL, case_id: 'a'.repeat(81) }],
  ['with a case version of 0', { ...REHEARSAL, case_version: 0 }],
  ['with a hash in capitals', { ...REHEARSAL, case_sha256: 'AB'.repeat(32) }],
  ['with attempt 101', { ...REHEARSAL, attempt: 101 }],
  ['with half an attempt', { ...REHEARSAL, attempt: 1.5 }],
  ['with a number as text', { ...REHEARSAL, attempt: '1' }],
  ['with another kind', { ...REHEARSAL, kind: 'trial' }],
  ['too large', `${JSON.stringify(REHEARSAL)}${' '.repeat(10_000)}`],
] as const) {
  test(`an attempt file ${name} stops the run before anything is written, also with tracking off`, async (t) => {
    const folder = await deckFolder(t, content);
    for (const env of [TRACED, UNTRACED, {}]) {
      const { exitCode, stdout, stderr, spans } = await standIn(folder, env);
      assert.equal(exitCode, 1);
      assert.match(stderr, /^Cannot use the experiment file .*experiment-attempt\.json: [^\n]+ Nothing was sent or written\.\n$/);
      assert.deepEqual([stdout, spans], ['', []]);
    }
    assert.deepEqual((await readdir(folder)).sort(), ['deck.json', EXPERIMENT_ATTEMPT_FILE]);
  });
}

test('a link, a folder or a pipe in the place of the attempt file stops the run', { timeout: 10_000 }, async (t) => {
  const linked = await deckFolder(t);
  await symlink(join(await deckFolder(t, REHEARSAL), EXPERIMENT_ATTEMPT_FILE), join(linked, EXPERIMENT_ATTEMPT_FILE));
  const linkedToNothing = await deckFolder(t);
  await symlink(join(linkedToNothing, 'nowhere'), join(linkedToNothing, EXPERIMENT_ATTEMPT_FILE));
  const withFolder = await deckFolder(t);
  await mkdir(join(withFolder, EXPERIMENT_ATTEMPT_FILE));
  const withPipe = await deckFolder(t);
  execFileSync('mkfifo', [join(withPipe, EXPERIMENT_ATTEMPT_FILE)]);
  for (const folder of [linked, linkedToNothing, withFolder, withPipe]) {
    const { exitCode, stderr } = await standIn(folder);
    assert.equal(exitCode, 1);
    assert.match(stderr, /^Cannot use the experiment file [^\n]+\n$/);
    assert.ok(!existsSync(join(folder, 'plan.json')));
  }
});

test('a paid run with an unusable attempt, or one of the other kind, sends nothing', async (t) => {
  for (const [attempt, sentence] of [
    ['{', /not valid JSON/],
    [REHEARSAL, /marks a rehearsal, but this would be a paid run/],
  ] as const) {
    const folder = await deckFolder(t, attempt);
    const { fetch, requests } = createFakeAnthropicFetch(() => ({ status: 500 }));
    const { exitCode, stderr } = await paid(folder, { fetch });
    assert.equal(exitCode, 1);
    assert.match(stderr, sentence);
    assert.equal(requests.length, 0);
    assert.deepEqual((await readdir(folder)).sort(), ['deck.json', EXPERIMENT_ATTEMPT_FILE]);
  }
  const { exitCode, stderr } = await standIn(await deckFolder(t, REAL));
  assert.equal(exitCode, 1);
  assert.match(stderr, /marks a real attempt, but this is a run with the free stand-in/);
});

test('--preview does not look at the attempt', async (t) => {
  const folder = await deckFolder(t, '{');
  assert.equal((await run(['plan', folder, '--preview'], TRACED)).exitCode, 0);
});

// ── The session ──────────────────────────────────────────────────────────────

test('the experiment is the session: the same id goes on, a missing file is written, and any other is refused', async (t) => {
  for (const existing of [undefined, JSON.stringify({ session_id: EXPERIMENT_ID })]) {
    const folder = await deckFolder(t, REHEARSAL);
    if (existing !== undefined) await writeFile(join(folder, TRACE_SESSION_FILE), existing);
    const { exitCode, stderr, spans } = await standIn(folder);
    assert.equal(exitCode, 0, stderr);
    assert.ok(spans.length > 0 && spans.every((span) => span.attributes['session.id'] === EXPERIMENT_ID));
    assert.deepEqual(await readJson(folder, TRACE_SESSION_FILE), { session_id: EXPERIMENT_ID });
  }
  for (const existing of [JSON.stringify({ session_id: OTHER_ID }), '{"session_id":']) {
    for (const env of [TRACED, UNTRACED]) {
      const folder = await deckFolder(t, REHEARSAL);
      await writeFile(join(folder, TRACE_SESSION_FILE), existing);
      const { exitCode, stderr } = await standIn(folder, env);
      assert.equal(exitCode, 1);
      assert.match(stderr, /^The experiment in [^\n]+ is not the session in [^\n]+ Nothing was sent or written\.\n$/);
      assert.ok(!existsSync(join(folder, 'plan.json')));
    }
  }
});

// ── Handing the trace id back ────────────────────────────────────────────────

test('a traced run names its trace, replacing the one of an earlier run, and check carries the same labels', async (t) => {
  const folder = await deckFolder(t, REHEARSAL);
  await writeFile(join(folder, TRACE_WRITTEN_FILE), JSON.stringify({ trace_id: OLD_TRACE_ID }));
  const planned = await standIn(folder);
  assert.deepEqual([planned.exitCode, planned.stderr], [0, '']);
  assert.deepEqual(await readJson(folder, TRACE_WRITTEN_FILE), { trace_id: traceIdOf(planned.spans) });

  // Damaged after the plan run: the labels belong to that run and come from its draft record.
  await writeFile(join(folder, EXPERIMENT_ATTEMPT_FILE), '{');
  const checked = await run(['check', folder], TRACED);
  assert.deepEqual([checked.spans.length, checked.stderr], [1, '']);
  for (const { attributes } of [...planned.spans, ...checked.spans]) {
    for (const [key, value] of Object.entries(REHEARSAL)) {
      assert.equal(attributes[`langfuse.trace.metadata.${key}`], JSON.stringify(value));
    }
  }
});

test('an unrecorded run goes on, names no trace and removes the name of an earlier one', async (t) => {
  for (const env of [UNTRACED, {}]) {
    const folder = await deckFolder(t, REHEARSAL);
    await writeFile(join(folder, TRACE_WRITTEN_FILE), JSON.stringify({ trace_id: OLD_TRACE_ID }));
    const { exitCode, stderr } = await standIn(folder, env);
    assert.deepEqual([exitCode, stderr], [0, '']);
    assert.ok(existsSync(join(folder, 'plan.json')));
    assert.ok(!existsSync(join(folder, TRACE_WRITTEN_FILE)));
    assert.ok(!existsSync(join(folder, TRACE_SESSION_FILE)));
  }
});

test('a run without an attempt file neither writes nor touches the trace file', async (t) => {
  const folder = await deckFolder(t);
  assert.equal((await standIn(folder)).exitCode, 0);
  assert.ok(!existsSync(join(folder, TRACE_WRITTEN_FILE)));
  await writeFile(join(folder, TRACE_WRITTEN_FILE), 'not ours');
  assert.equal((await standIn(folder)).exitCode, 0);
  assert.equal(await readFile(join(folder, TRACE_WRITTEN_FILE), 'utf8'), 'not ours');
});

test('an earlier trace file that cannot be removed stops the run', async (t) => {
  const folder = await deckFolder(t, REHEARSAL);
  await mkdir(join(folder, TRACE_WRITTEN_FILE));
  const { exitCode, stderr, spans } = await standIn(folder);
  assert.equal(exitCode, 1);
  assert.match(stderr, /^Cannot remove [^\n]+trace-written\.json[^\n]+ Nothing was sent or written\.\n$/);
  assert.equal(spans.length, 0);
  assert.ok(!existsSync(join(folder, 'plan.json')));
});

test('a paid run that failed still names its trace', async (t) => {
  const folder = await deckFolder(t, REAL);
  const { fetch, requests } = createFakeAnthropicFetch(() => ({ status: 400 }));
  const { exitCode, spans, stderr } = await paid(folder, { fetch });
  assert.equal(exitCode, 1);
  assert.match(stderr, /^Plan failed: /);
  assert.ok(requests.length > 0);
  assert.deepEqual(await readJson(folder, TRACE_WRITTEN_FILE), { trace_id: traceIdOf(spans) });
});

test('an interrupted paid run names its trace while a second signal still cannot end it', async (t) => {
  const folder = await deckFolder(t, REAL);
  let interrupt: ((signal: InterruptSignal) => void) | undefined;
  let wasWrittenBeforeListenerLeft: boolean | null = null;
  const onInterrupt: PlanEnvironment['onInterrupt'] = (listener) => {
    interrupt = listener;
    return () => {
      wasWrittenBeforeListenerLeft ??= existsSync(join(folder, TRACE_WRITTEN_FILE));
    };
  };
  const { fetch } = createFakeAnthropicFetch(() => {
    interrupt?.('SIGINT');
    return { status: 400 };
  });
  const { exitCode, spans } = await paid(folder, { fetch, onInterrupt });
  assert.equal(exitCode, 130);
  assert.equal(wasWrittenBeforeListenerLeft, true);
  assert.deepEqual(await readJson(folder, TRACE_WRITTEN_FILE), { trace_id: traceIdOf(spans) });
});

test('a trace file that cannot be written costs one line, not the plan', async (t) => {
  const folder = await deckFolder(t, REHEARSAL);
  let stderr = '';
  // A folder that appears in its place during the run makes the write fail.
  const makeFolderDuringRun = (text: string) => {
    if (text === 'Done: annotate\n') mkdirSync(join(folder, TRACE_WRITTEN_FILE));
  };
  const io = { stdout: { write: makeFolderDuringRun }, stderr: { write: (text: string) => (stderr += text) } };
  const environment = { env: { ...TRACED, HOME: folder }, fetch: refusingFetch, traceExporter: new MemoryTraceExporter() };
  const exitCode = await runCli(['plan', folder, '--stand-in'], io, environment);
  await flushTracing();
  assert.equal(exitCode, 0);
  assert.match(stderr, /^Cannot write [^\n]+trace-written\.json \(E[A-Z]+\)\. The run itself is not affected\.\n$/);
  assert.ok(existsSync(join(folder, 'plan.json')));
});
