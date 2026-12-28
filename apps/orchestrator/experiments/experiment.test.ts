// Runs whole experiments with stand-ins: the `plan` command runs in this process, with a key that
// is not real and a fetch that answers from a recorded run. Nothing here can reach a model.
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { runPlanCommand } from '../../cli/src/plan-command.ts';
import { FIXTURE_DECKS_DIR } from '../../media-executor/src/testing/fixture-decks.ts';
import { readReferenceRun } from '../director/testing/reference-runs.ts';
import { createFakeAnthropicFetch } from '../gateway/testing/fake-anthropic.ts';
import { experimentCommand } from './experiment-command.ts';
import type { ExperimentEnvironment } from './experiment-command.ts';
import { readReviews } from './person-review.ts';
import { readRunRecord } from './record-files.ts';
import type { CommandRunner } from './run-attempt.ts';
import type { RunRecord } from './run-record.ts';

const CLAIM = { dimension: 'factual_accuracy', capability: 'obeys_source', critical: true };
const EXPERIMENT = {
  schema_version: 1,
  experiment_id: '6a1f0a2e-6f0b-4c1e-9d55-0d8a4f6f2b11',
  question: { text: 'Is anything said that the deck does not say?', decides: 'factual_accuracy', smallest_change_that_matters: 0.1 },
  repeats: 2,
  cases: [
    {
      id: 'charts',
      version: 1,
      family: 'charts',
      split: 'trial',
      approved: false,
      content_in_traces: false,
      command: 'plan',
      input: 'charts-input',
      claims: [
        { ...CLAIM, id: 'not-invented', statement: 'The moon is made of cheese', wanted: 'absent', never_say: ['cheese'] },
        { ...CLAIM, id: 'says-zebra', statement: 'A zebra is in the chart', wanted: 'present', critical: false, exact: [['zebra']] },
      ],
    },
  ],
};

interface Bench {
  folder: string;
  lines: string[];
  // The commands that were started.
  started: string[][];
  environment: ExperimentEnvironment;
  run(...argv: string[]): Promise<number>;
  record(): Promise<{ folder: string; record: RunRecord; sha256: string }>;
}

async function bench(t: TestContext, runCommand: CommandRunner, answers: string[] = []): Promise<Bench> {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-experiment-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await mkdir(join(folder, 'charts-input'));
  await copyFile(join(FIXTURE_DECKS_DIR, 'charts.deck.json'), join(folder, 'charts-input', 'deck.json'));
  await writeFile(join(folder, 'experiment.json'), JSON.stringify(EXPERIMENT));
  const lines: string[] = [];
  const started: string[][] = [];
  const environment: ExperimentEnvironment = {
    readCode: async () => ({ commit: 'a'.repeat(40), branch: 'main', changes: null }),
    runCommand: (args, options) => {
      started.push(args);
      return runCommand(args, options);
    },
    isStopped: () => false,
    conversation: { say: (line) => lines.push(line), ask: async () => answers.shift() ?? null },
  };
  return {
    folder,
    lines,
    started,
    environment,
    run: (...argv) => experimentCommand(argv, environment),
    async record() {
      const [runId, ...others] = await readdir(join(folder, 'runs'));
      assert.ok(runId !== undefined && others.length === 0, 'expected one run');
      const reading = await readRunRecord(join(folder, 'runs', runId));
      assert.ok(reading.status !== 'refused', 'the record is refused');
      return { folder: join(folder, 'runs', runId), record: reading.record, sha256: reading.sha256 };
    },
  };
}

function planInThisProcess(fetchFunction: typeof fetch): CommandRunner {
  return async (args) => {
    let output = '';
    let errors = '';
    const io = { stdout: { write: (text: string) => (output += text) }, stderr: { write: (text: string) => (errors += text) } };
    const exitCode = await runPlanCommand(args, io, { env: { ANTHROPIC_API_KEY: 'test-key-not-real' }, fetch: fetchFunction });
    return { exitCode, output: output + errors, lastError: errors.trim().split('\n').at(-1) ?? '' };
  };
}

const sendsNothing = planInThisProcess(async () => {
  throw new Error('this test must not send any request');
});

async function recordedReplies(): Promise<CommandRunner> {
  const reference = await readReferenceRun('charts', 'standard');
  const fake = createFakeAnthropicFetch((body) => {
    const call = reference.calls.find((recorded) => recorded.prompt === body.messages[0].content[0].text);
    assert.ok(call !== undefined, 'the fake was asked something the reference never sent');
    return { text: call.stage === 'annotate' ? (call.reply_text ?? '') : JSON.stringify(call.reply), usage: { input_tokens: 100, output_tokens: 20 } };
  });
  return planInThisProcess(fake.fetch);
}

async function digestOf({ run, folder, lines }: Bench): Promise<string> {
  assert.equal(await run('price', folder), 0);
  const digest = lines.at(-1)?.match(/--confirm-cost ([0-9a-f]{64})$/)?.[1];
  assert.ok(digest !== undefined, 'the price ends with the command to run');
  lines.length = 0;
  return digest;
}

test('the price names the expected and the highest cost of all attempts and starts nothing', async (t) => {
  const { run, folder, lines, started } = await bench(t, sendsNothing);
  assert.equal(await run('price', folder), 0);
  const text = lines.join('\n');
  assert.match(text, /charts: about \$\d+\.\d+, at most \$\d+\.\d+ for 2 attempts/);
  assert.match(text, /Total: about \$\d+\.\d+, at most \$\d+\.\d+, for 2 attempts/);
  assert.match(text, /1 of 1 cases are drafts, so this is a trial and no benchmark/);
  assert.deepEqual(started, []);
  assert.deepEqual((await readdir(folder)).toSorted(), ['charts-input', 'experiment.json']);
});

test('a rehearsal records every attempt, without a cost, and says that it is no benchmark', async (t) => {
  const { run, folder, lines, record: read } = await bench(t, sendsNothing);
  assert.equal(await run('run', folder, '--stand-in'), 0, lines.join('\n'));
  const { record, folder: runFolder } = await read();
  assert.equal(record.kind, 'rehearsal');
  assert.deepEqual(record.attempts.map(({ attempt, status }) => [attempt, status]), [[1, 'finished'], [2, 'finished']]);
  assert.deepEqual(record.attempts[0]?.marks.map(({ id, outcome, found }) => [id, outcome, found]), [
    ['not-invented', 'undecided', {}],
    ['says-zebra', 'not_met', { plan: false }],
  ]);
  assert.equal(record.attempts[0]?.costs.model_paid_usd, 0);
  assert.match(lines.join('\n'), /REHEARSAL/);
  assert.match(lines.join('\n'), /TRIAL: no person approved the expected results of charts/);
  const about = JSON.parse(await readFile(join(runFolder, 'attempts', 'charts-2', 'experiment-attempt.json'), 'utf8'));
  assert.deepEqual([about.case_id, about.attempt, about.kind], ['charts', 2, 'rehearsal']);
});

test('what a case expects never reaches the folder of the command', async (t) => {
  const { run, folder, record: read } = await bench(t, sendsNothing);
  await run('run', folder, '--stand-in');
  const { folder: runFolder } = await read();
  const attemptFolder = join(runFolder, 'attempts', 'charts-1');
  for (const entry of await readdir(attemptFolder, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      assert.doesNotMatch(await readFile(join(entry.parentPath, entry.name), 'utf8'), /cheese|zebra/, entry.name);
    }
  }
});

test('an approved run uses the approved price, once, and records tokens and cost', async (t) => {
  const table = await bench(t, await recordedReplies());
  const { run, folder, lines, started } = table;
  const digest = await digestOf(table);
  assert.equal(await run('run', folder, '--confirm-cost', digest), 0, lines.join('\n'));
  const { record } = await table.record();
  assert.equal(record.kind, 'real');
  for (const { costs, tokens } of record.attempts) {
    assert.ok(costs.model_estimated_usd > 0 && tokens.input > 0 && tokens.output > 0);
    assert.equal(costs.model_paid_usd, null, 'only the bill says what was paid');
  }
  assert.ok(record.version_tested.models.every((model) => model.provider === 'anthropic'));
  assert.equal(started.length, 2);

  assert.equal(await run('run', folder, '--confirm-cost', digest), 1);
  assert.match(lines.at(-1) ?? '', /was used already. Nothing was sent/);
  assert.equal(started.length, 2);
});

test('a price for other cases, or for a version with changes, starts nothing', async (t) => {
  const table = await bench(t, sendsNothing);
  const { run, folder, lines, started, environment } = table;
  const digest = await digestOf(table);
  await writeFile(join(folder, 'experiment.json'), JSON.stringify({ ...EXPERIMENT, repeats: 3 }));
  assert.equal(await run('run', folder, '--confirm-cost', digest), 1);
  assert.match(lines.at(-1) ?? '', /Nothing was sent/);

  const changed: ExperimentEnvironment = { ...environment, readCode: async () => ({ commit: 'a'.repeat(40), branch: null, changes: ' M a.ts\n' }) };
  assert.equal(await experimentCommand(['run', folder, '--confirm-cost', await digestOf(table)], changed), 1);
  assert.match(lines.at(-1) ?? '', /not committed/);
  assert.deepEqual(started, []);
});

test('three failures in a row end the run, and the rest counts as not run', async (t) => {
  const { run, folder, started, record: read } = await bench(t, async () => ({ exitCode: 1, output: 'no\n', lastError: 'The key was refused.' }));
  await writeFile(join(folder, 'experiment.json'), JSON.stringify({ ...EXPERIMENT, repeats: 5 }));
  assert.equal(await run('run', folder, '--stand-in'), 1);
  const { record } = await read();
  assert.deepEqual(record.attempts.map((attempt) => attempt.status), ['crashed', 'crashed', 'crashed', 'not_run', 'not_run']);
  assert.deepEqual(record.attempts[0]?.failure, { step: 'plan', code: 'exit_1', message: 'The key was refused.' });
  assert.equal(started.length, 3);
});

test('after a stop no other attempt starts, and the record is still written', async (t) => {
  const { folder, environment, record: read } = await bench(t, sendsNothing);
  let isStopped = false;
  const stopping: ExperimentEnvironment = {
    ...environment,
    isStopped: () => isStopped,
    runCommand: async () => {
      isStopped = true;
      return { exitCode: 130, output: '', lastError: 'Interrupted.' };
    },
  };
  assert.equal(await experimentCommand(['run', folder, '--stand-in'], stopping), 1);
  assert.deepEqual((await read()).record.attempts.map((attempt) => attempt.status), ['not_run', 'not_run']);
});

test('a person is asked about each claim without hearing what is wanted, and not twice', async (t) => {
  const answers = ['n', 'maybe', 'y a zebra is there', 'q'];
  const { run, folder, lines, record: read } = await bench(t, sendsNothing, answers);
  await run('run', folder, '--stand-in');
  const { folder: runFolder, record, sha256 } = await read();
  lines.length = 0;
  assert.equal(await run('review', runFolder), 0);
  assert.match(lines.at(-1) ?? '', /Saved 2 answers/);
  assert.doesNotMatch(lines.join('\n'), /absent|critical|undecided|baseline/);
  const saved = await readReviews(runFolder, record, sha256);
  assert.ok(saved.status !== 'refused');
  assert.deepEqual(saved.reviews[0]?.marks.map(({ claim_id, outcome, comment }) => [claim_id, outcome, comment]), [
    ['not-invented', 'met', null],
    ['says-zebra', 'met', 'a zebra is there'],
  ]);

  lines.length = 0;
  answers.push('y', 'q');
  await run('review', runFolder);
  assert.ok(!lines.includes('\nNarration 1 of 2'), 'the first narration is answered already');

  lines.length = 0;
  assert.equal(await run('show', runFolder), 0);
  assert.match(lines.join('\n'), /not-invented \(critical\): 1 met, 1 not met/);
});

test('an input folder with an earlier plan in it is refused', async (t) => {
  const { run, folder, lines, started } = await bench(t, sendsNothing);
  await writeFile(join(folder, 'charts-input', 'plan.json'), '{}');
  assert.equal(await run('run', folder, '--stand-in'), 1);
  assert.match(lines.at(-1) ?? '', /it holds plan.json/);
  assert.deepEqual(started, []);
});

test('a wrong command line prints the usage', async (t) => {
  const { run, folder, lines } = await bench(t, sendsNothing);
  for (const argv of [[], ['run', folder], ['run', folder, '--confirm-cost'], ['run', folder, '--stand-in', 'more'], ['price', folder, '--now']]) {
    lines.length = 0;
    assert.equal(await run(...argv), 2, argv.join(' '));
    assert.match(lines[0] ?? '', /^Usage/);
  }
});
