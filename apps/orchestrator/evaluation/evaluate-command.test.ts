import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { findUnsafeCharacter, UNSAFE_TEXT } from '../../../packages/contracts/src/testing/unsafe-characters.ts';
import type { TrackingChoice } from '../gateway/langfuse-setup.ts';
import { runEvaluateCommand } from './evaluate-command.ts';
import type { EvaluationEnvironment } from './evaluate-command.ts';
import { startFakeLangfuse } from './testing/fake-langfuse.ts';
import { sampleCase, sampleManifest, writeDataset } from './testing/sample-dataset.ts';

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

test('a push that fails says how many cases arrived', async (t) => {
  const server = await startFakeLangfuse(() => ({ status: 401 }));
  t.after(() => server.close());
  const { exitCode, stderr } = await evaluate([datasetFolder, '--push'], { env: { ...KEYS, LANGFUSE_BASE_URL: server.baseUrl }, fetch });
  assert.equal(exitCode, 1);
  assert.match(stderr, /did not accept the keys \(HTTP 401\)\. 0 of 1 cases were pushed; pushing again is safe\.\n$/);
});
