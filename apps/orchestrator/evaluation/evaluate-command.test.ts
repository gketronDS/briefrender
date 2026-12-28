import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { findUnsafeCharacter, UNSAFE_TEXT } from '../../../packages/contracts/src/testing/unsafe-characters.ts';
import { flushTracing } from '../gateway/langfuse-setup.ts';
import type { TrackingChoice } from '../gateway/langfuse-setup.ts';
import { MemoryTraceExporter } from '../gateway/testing/memory-trace-exporter.ts';
import { runEvaluateCommand } from './evaluate-command.ts';
import type { EvaluationEnvironment } from './evaluate-command.ts';
import { startFakeLangfuse } from './testing/fake-langfuse.ts';
import { newRepositoryDatasetFolder, sampleCase, sampleManifest, writeDataset } from './testing/sample-dataset.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-evaluate-'));
after(() => rm(scratch, { recursive: true, force: true }));
const datasetFolder = await writeDataset(join(scratch, 'sample'), sampleManifest(['a']), { a: sampleCase('a') });

const TRACKING_ON: TrackingChoice = { kind: 'on' };
let runCount = 0;
// Runs the command with its own results folder and, unless a test gives one, no network.
async function evaluate(argv: string[], change: Partial<EvaluationEnvironment> = {}) {
  runCount += 1;
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const noNetwork = async () => assert.fail('nothing may be sent');
  const resultsFolder = join(scratch, `results-${runCount}`);
  const environment: EvaluationEnvironment = { env: {}, trackingChoice: TRACKING_ON, fetch: noNetwork, resultsFolder, now: () => new Date('2026-01-02T03:04:05.678Z'), ...change };
  const exitCode = await runEvaluateCommand(argv, io, environment);
  return { exitCode, stdout, stderr, resultsFolder };
}

test('--stand-in checks every case, writes the results and gives no score', async () => {
  const { exitCode, stdout, stderr, resultsFolder } = await evaluate([datasetFolder, '--stand-in']);
  assert.equal(exitCode, 0, stderr);
  assert.match(stdout, /not quality/);
  const names = await readdir(resultsFolder);
  assert.deepEqual(names, ['sample-dataset-v3-free-stand-in-20260102T030405678Z.json']);
  const results = JSON.parse(await readFile(join(resultsFolder, names[0]!), 'utf8'));
  assert.equal(results.cases[0].case_id, 'a');
  assert.ok(stdout.includes(`Wrote ${join(resultsFolder, names[0]!)}`));
});

test('--stand-in exits with 1 when a case could not run, and still writes the results', async () => {
  const undrawable = sampleCase('a');
  undrawable.brief.slides[0]!.heading = '日本';
  const folder = await writeDataset(join(scratch, 'undrawable'), sampleManifest(['a']), { a: undrawable });
  const { exitCode, resultsFolder } = await evaluate([folder, '--stand-in']);
  assert.equal(exitCode, 1);
  assert.equal((await readdir(resultsFolder)).length, 1);
});

test('results that cannot be written are one plain sentence', async () => {
  const file = join(scratch, 'a-file');
  await writeFile(file, '');
  const { exitCode, stderr } = await evaluate([datasetFolder, '--stand-in'], { resultsFolder: join(file, 'inside') });
  assert.equal(exitCode, 1);
  assert.match(stderr, /^Cannot write output: .*\(ENOTDIR\)\n$/);
});

test('--preview prints the figures, writes nothing and sends nothing', async () => {
  const { exitCode, stdout, resultsFolder } = await evaluate([datasetFolder, '--preview'], { env: { ANTHROPIC_API_KEY: 'made-up' } });
  assert.equal(exitCode, 0);
  assert.match(stdout, /Total +3 \(up to 5\)/);
  await assert.rejects(readdir(resultsFolder), { code: 'ENOENT' });
});

for (const flags of [['--confirm-cost', 'abc'], ['--confirm-cost=abc'], ['--paid'], ['--live']]) {
  test(`there is no paid mode: ${flags.join(' ')} is refused in one sentence`, async () => {
    const { exitCode, stdout, stderr } = await evaluate([datasetFolder, ...flags]);
    assert.equal(exitCode, 2);
    assert.equal(stdout, '');
    assert.match(stderr, /^There is no paid mode: .*Message Batches.*not built\.\n$/);
  });
}

for (const argv of [[], [datasetFolder], [datasetFolder, '--stand-in', '--preview'], [datasetFolder, 'other', '--preview'], [' ', '--preview'], [datasetFolder, '--preview', '--nothing']]) {
  test(`bad usage: ${JSON.stringify(argv.map((word) => (word === datasetFolder ? 'folder' : word)))}`, async () => {
    const { exitCode, stderr } = await evaluate(argv);
    assert.equal(exitCode, 2);
    assert.match(stderr, /^Usage: npm run evaluate -- /);
  });
}

test('a broken dataset is refused before anything runs, and hostile text is printed safely', async () => {
  const folder = await writeDataset(join(scratch, 'hostile'), sampleManifest(['a']), { a: { ...sampleCase('a'), [UNSAFE_TEXT]: 1 } });
  const { exitCode, stdout, stderr } = await evaluate([folder, '--stand-in']);
  assert.equal(exitCode, 1);
  assert.equal(stdout, '');
  assert.match(stderr, /^Cannot use the dataset: 1 problem\(s\) found\. Nothing was run\.\n/);
  assert.equal(findUnsafeCharacter(stderr), null);
});

test('a plain name that is no dataset is refused, and the sentence says how to name a folder', async () => {
  const { exitCode, stderr } = await evaluate(['no-such-dataset', '--preview']);
  assert.equal(exitCode, 1);
  assert.match(stderr, /There is no dataset called "no-such-dataset"/);
});

const KEYS = { LANGFUSE_PUBLIC_KEY: 'pk-lf-made-up', LANGFUSE_SECRET_KEY: 'sk-lf-made-up' };

test('--push sends the cases to the server in the settings', async (t) => {
  const server = await startFakeLangfuse();
  t.after(() => server.close());
  const { exitCode, stdout, stderr } = await evaluate([datasetFolder, '--push'], { env: { ...KEYS, LANGFUSE_BASE_URL: server.baseUrl }, fetch });
  assert.equal(exitCode, 0, stderr);
  assert.equal(stdout, `Pushed 1 case(s) to the dataset "sample-dataset" at ${server.baseUrl}. Pushing again changes them in place.\n`);
  assert.equal(server.items.size, 1);
});

const pushRefusals: [name: string, env: Record<string, string>, expected: RegExp, trackingChoice?: TrackingChoice][] = [
  ['no keys are set', {}, /No Langfuse server is set up.*Nothing was sent\./],
  ['tracking is turned off', KEYS, /^Tracking is turned off.*Nothing was sent\.\n$/, { kind: 'off' }],
  ['the choice cannot be read', KEYS, /^Cannot tell: damaged\. Nothing was sent\.\n$/, { kind: 'unreadable', message: 'Cannot tell: damaged.' }],
  ['no choice can be looked up', KEYS, /^Cannot tell: no home\. Nothing was sent\.\n$/, { kind: 'no-home', message: 'Cannot tell: no home.' }],
  ['the address is the cloud', { ...KEYS, LANGFUSE_BASE_URL: 'https://cloud.langfuse.com' }, /cloud.*Nothing was sent\./],
  ['records are only saved', { BRIEFRENDER_TRACE_STORE: scratch }, /^Records are only saved here.*Nothing was sent\.\n$/],
  ['one key is missing', { LANGFUSE_PUBLIC_KEY: 'pk-lf-made-up' }, /LANGFUSE_SECRET_KEY.*Nothing was sent\./],
];

for (const [name, env, expected, trackingChoice = TRACKING_ON] of pushRefusals) {
  test(`--push is refused when ${name}`, async () => {
    const { exitCode, stderr } = await evaluate([datasetFolder, '--push'], { env, trackingChoice });
    assert.equal(exitCode, 1);
    assert.match(stderr, expected);
    assert.doesNotMatch(stderr, /made-up/);
  });
}

// ── Tracing of --stand-in ────────────────────────────────────────────────────

test('--stand-in with tracking set up is traced, and says where and that text is recorded', async (t) => {
  const anonymised = sampleCase('b');
  anonymised.provenance.kind = 'anonymised';
  const folder = await newRepositoryDatasetFolder();
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeDataset(folder, sampleManifest(['a', 'b']), { a: sampleCase('a'), b: anonymised });
  const traceExporter = new MemoryTraceExporter();
  const { exitCode, stdout, stderr, resultsFolder } = await evaluate([folder, '--stand-in'], { env: KEYS, traceExporter });
  assert.equal(await flushTracing(), null);

  assert.equal(exitCode, 0, stderr);
  const [startLine, textLine] = stdout.split('\n');
  const sessionId = /^Tracing this evaluation to http:\/\/localhost:3000 \(environment "evaluation", session ([0-9a-f-]{36})\)\. To turn tracking off, run: /.exec(startLine!)?.[1];
  assert.ok(sessionId !== undefined, startLine);
  assert.equal(
    textLine,
    'The full prompts and replies of 1 of 2 case(s) are recorded at http://localhost:3000, because these cases are made up or public and belong to this repository. No text of the other cases is recorded.',
  );
  const spans = traceExporter.getFinishedSpans();
  assert.equal(spans.filter((span) => span.name === 'briefrender.evaluation_case').length, 2);
  assert.ok(spans.every((span) => span.attributes['session.id'] === sessionId));
  assert.equal((await readdir(resultsFolder)).length, 1);
});

test('--stand-in on a folder of one\'s own says that no text is recorded', async () => {
  const traceExporter = new MemoryTraceExporter();
  const { exitCode, stdout } = await evaluate([datasetFolder, '--stand-in'], { env: KEYS, traceExporter });
  assert.equal(await flushTracing(), null);
  assert.equal(exitCode, 0);
  assert.equal(stdout.split('\n')[1], 'No prompt or reply text is recorded: that is done only for made-up or public cases in this repository\'s own datasets folder.');
});

for (const [name, env, trackingChoice] of [
  ['turned off', KEYS, { kind: 'off' }],
  ['not set up', {}, TRACKING_ON],
  ['not set up, and there is no home folder', {}, { kind: 'no-home', message: 'No home.' }],
] as [string, Record<string, string>, TrackingChoice][]) {
  test(`--stand-in with tracking ${name} runs as before and says nothing about it`, async () => {
    const traceExporter = new MemoryTraceExporter();
    const langSmith = { LANGSMITH_TRACING: 'true' };
    const { exitCode, stdout } = await evaluate([datasetFolder, '--stand-in'], { env: { ...env, ...langSmith }, trackingChoice, traceExporter });
    assert.equal(await flushTracing(), null);
    assert.equal(exitCode, 0);
    assert.doesNotMatch(stdout, /trac(e|ing)|track/i);
    assert.equal(traceExporter.getFinishedSpans().length, 0);
  });
}

for (const [name, env, trackingChoice, expected] of [
  ['the choice cannot be read', KEYS, { kind: 'unreadable', message: 'Cannot tell: damaged.' }, /^Cannot tell: damaged\. Nothing was run\.\n$/],
  ['the address is the cloud', { ...KEYS, LANGFUSE_BASE_URL: 'https://cloud.langfuse.com' }, TRACKING_ON, /cloud.*Nothing was run\.\n$/],
  ['LangSmith would listen too', { ...KEYS, LANGSMITH_TRACING: 'true' }, TRACKING_ON, /^LangSmith tracing is turned on \(LANGSMITH_TRACING\).*Nothing was run\.\n$/],
] as [string, Record<string, string>, TrackingChoice, RegExp][]) {
  test(`--stand-in is refused when ${name}`, async () => {
    const { exitCode, stdout, stderr, resultsFolder } = await evaluate([datasetFolder, '--stand-in'], { env, trackingChoice });
    assert.equal(exitCode, 1);
    assert.equal(stdout, '');
    assert.match(stderr, expected);
    await assert.rejects(readdir(resultsFolder), { code: 'ENOENT' });
  });
}

test('a push that fails says how many cases arrived', async (t) => {
  const server = await startFakeLangfuse(() => ({ status: 401 }));
  t.after(() => server.close());
  const { exitCode, stderr } = await evaluate([datasetFolder, '--push'], { env: { ...KEYS, LANGFUSE_BASE_URL: server.baseUrl }, fetch });
  assert.equal(exitCode, 1);
  assert.match(stderr, /did not accept the keys \(HTTP 401\)\. 0 of 1 cases were pushed; pushing again is safe\.\n$/);
});

// The text of every file in the storage, one after another.
async function readSavedFiles(store: string): Promise<string> {
  const names = await readdir(store);
  assert.ok(names.length > 0);
  const texts = await Promise.all(names.map((name) => readFile(join(store, name), 'utf8')));
  return texts.join('\n');
}

test('--stand-in saves its records in the trace storage when no server is set up', async () => {
  const store = await mkdtemp(join(scratch, 'store-'));
  const { exitCode, stdout, stderr } = await evaluate([datasetFolder, '--stand-in'], { env: { BRIEFRENDER_TRACE_STORE: store } });
  assert.equal(await flushTracing(), null);
  assert.equal(exitCode, 0, stderr);
  assert.ok(stdout.startsWith(`Saving the trace of this evaluation to ${store} (environment "evaluation", session `), stdout);
  assert.ok((await readSavedFiles(store)).includes('briefrender.evaluation_case'));
});

for (const [name, contentSetting] of [
  ['without BRIEFRENDER_TRACE_CONTENT', {}],
  ['with BRIEFRENDER_TRACE_CONTENT=1', { BRIEFRENDER_TRACE_CONTENT: '1' }],
] as const) {
  test(`the saved files hold the text of a made-up case and none of an anonymised one, ${name}`, async (t) => {
    const madeUp = sampleCase('a');
    madeUp.brief.slides[0]!.heading = 'Week 7 for Quillmark';
    const anonymised = sampleCase('b');
    anonymised.provenance.kind = 'anonymised';
    anonymised.brief.slides[0]!.heading = 'Week 7 for Brackwater';
    const folder = await newRepositoryDatasetFolder();
    t.after(() => rm(folder, { recursive: true, force: true }));
    await writeDataset(folder, sampleManifest(['a', 'b']), { a: madeUp, b: anonymised });
    const store = await mkdtemp(join(scratch, 'store-'));

    const { exitCode, stderr } = await evaluate([folder, '--stand-in'], { env: { ...contentSetting, BRIEFRENDER_TRACE_STORE: store } });
    assert.equal(await flushTracing(), null);

    assert.equal(exitCode, 0, stderr);
    const saved = await readSavedFiles(store);
    // Both cases were saved, so the second name is missing because its text was left out.
    assert.equal(saved.split('"briefrender.evaluation_case"').length - 1, 2);
    assert.ok(saved.includes('Quillmark'));
    assert.ok(!saved.includes('Brackwater'));
  });
}

test('--stand-in is refused before anything runs when the trace storage cannot be used', async () => {
  const file = join(scratch, 'not-a-folder');
  await writeFile(file, '');
  const { exitCode, stdout, stderr, resultsFolder } = await evaluate([datasetFolder, '--stand-in'], { env: { BRIEFRENDER_TRACE_STORE: file } });
  assert.equal(exitCode, 1);
  assert.equal(stdout, '');
  assert.match(stderr, /is not a folder\..*Nothing was run\.\n$/);
  await assert.rejects(readdir(resultsFolder), { code: 'ENOENT' });
});
