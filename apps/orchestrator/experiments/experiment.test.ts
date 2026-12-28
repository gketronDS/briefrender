// Runs whole experiments with stand-ins: the `plan` command runs in this process, with a key that
// is not real and a fetch that answers from a recorded run. Nothing here can reach a model.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { runPlanCommand } from '../../cli/src/plan-command.ts';
import { runStoryCommand } from '../../cli/src/story-command.ts';
import { previewStory } from '../../cli/src/story-folder.ts';
import { FIXTURE_DECKS_DIR } from '../../media-executor/src/testing/fixture-decks.ts';
import { readReferenceRun } from '../director/testing/reference-runs.ts';
import { createFakeAnthropicFetch } from '../gateway/testing/fake-anthropic.ts';
import { compareCommand } from './compare-command.ts';
import { EXAMPLE_REQUEST, exampleMaterial, exampleReply, verdictsFor } from '../story/testing/example-story.ts';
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
      command: { name: 'plan' },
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
  change(experiment: object): Promise<void>;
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
    paidRunRefusal: async () => null,
    isTraced: async () => true,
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
    change: (experiment) => writeFile(join(folder, 'experiment.json'), JSON.stringify(experiment)),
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

function inThisProcess(fetchFunction: typeof fetch): CommandRunner {
  return async (args) => {
    let output = '';
    let errors = '';
    const io = { stdout: { write: (text: string) => (output += text) }, stderr: { write: (text: string) => (errors += text) } };
    const [name, ...others] = args;
    const environment = { env: { ANTHROPIC_API_KEY: 'test-key-not-real' }, fetch: fetchFunction };
    const exitCode = name === 'story' ? await runStoryCommand(others, io, environment) : await runPlanCommand(args, io, environment);
    return { exitCode, output: output + errors, lastError: errors.trim().split('\n').at(-1) ?? '' };
  };
}

const sendsNothing = inThisProcess(async () => {
  throw new Error('this test must not send any request');
});

async function recordedReplies(): Promise<CommandRunner> {
  const reference = await readReferenceRun('charts', 'standard');
  const fake = createFakeAnthropicFetch((body) => {
    const call = reference.calls.find((recorded) => recorded.prompt === body.messages[0].content[0].text);
    assert.ok(call !== undefined, 'the fake was asked something the reference never sent');
    return { text: call.stage === 'annotate' ? (call.reply_text ?? '') : JSON.stringify(call.reply), usage: { input_tokens: 100, output_tokens: 20 } };
  });
  return inThisProcess(fake.fetch);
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

test('the price says when Langfuse would not see the run', async (t) => {
  const { folder, lines, environment } = await bench(t, sendsNothing);
  assert.equal(await experimentCommand(['price', folder], { ...environment, isTraced: async () => false }), 0);
  assert.match(lines.at(-1) ?? '', /would not be seen there/);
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

  await rm(join(folder, 'runs'), { recursive: true });
  assert.equal(await run('run', folder, '--confirm-cost', digest), 1);
  assert.match(lines.at(-1) ?? '', /was used already. Nothing was sent/);
  assert.equal(started.length, 2);
});

test('a price for other cases, or for a version with changes, starts nothing', async (t) => {
  const table = await bench(t, sendsNothing);
  const { run, folder, lines, started, environment } = table;
  const digest = await digestOf(table);
  await table.change({ ...EXPERIMENT, repeats: 3 });
  assert.equal(await run('run', folder, '--confirm-cost', digest), 1);
  assert.match(lines.at(-1) ?? '', /Nothing was sent/);

  const changed: ExperimentEnvironment = { ...environment, readCode: async () => ({ commit: 'a'.repeat(40), branch: null, changes: ' M a.ts\n' }) };
  assert.equal(await experimentCommand(['run', folder, '--confirm-cost', await digestOf(table)], changed), 1);
  assert.match(lines.at(-1) ?? '', /not committed/);
  assert.deepEqual(started, []);
});

test('three failures in a row end the run, and the rest counts as not run', async (t) => {
  const { run, folder, started, change, record: read } = await bench(t, async () => ({ exitCode: 1, output: 'no\n', lastError: 'The key was refused.' }));
  await change({ ...EXPERIMENT, repeats: 5 });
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
  const answers = ['n', 'n', 'maybe', 'y a zebra is there', 'q'];
  const { run, folder, lines, record: read } = await bench(t, sendsNothing, answers);
  await run('run', folder, '--stand-in');
  const { folder: runFolder, record, sha256 } = await read();
  lines.length = 0;
  assert.equal(await run('review', runFolder), 0);
  assert.match(lines.at(-1) ?? '', /Saved 2 answers/);
  assert.doesNotMatch(lines.join('\n'), /absent|critical|undecided|baseline/);
  const saved = await readReviews(runFolder, record, sha256);
  assert.ok(saved.status !== 'refused');
  assert.equal(saved.reviews[0]?.was_blind, true);
  assert.deepEqual(saved.reviews[0]?.marks.map(({ claim_id, outcome, comment }) => [claim_id, outcome, comment]), [
    ['not-invented', 'met', null],
    ['says-zebra', 'met', 'a zebra is there'],
  ]);

  lines.length = 0;
  answers.push('y', 'y', 'q');
  await run('review', runFolder);
  assert.ok(!lines.includes('\nResult 1 of 2'), 'the first narration is answered already');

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

test('two runs that start together with one approval pay once', async (t) => {
  const table = await bench(t, await recordedReplies());
  const digest = await digestOf(table);
  const results = await Promise.all([1, 2].map(() => table.run('run', table.folder, '--confirm-cost', digest)));
  assert.deepEqual(results.toSorted(), [0, 1]);
  assert.equal(table.started.length, 2);
});

test('when a paid run would be refused, the approval is not used up', async (t) => {
  const table = await bench(t, sendsNothing);
  const digest = await digestOf(table);
  assert.equal(await experimentCommand(['run', table.folder, '--confirm-cost', digest], { ...table.environment, paidRunRefusal: async () => 'There is no key.' }), 1);
  assert.equal(await digestOf(table), digest);
  assert.deepEqual(table.started, []);
});

test('an experiment that could not be recorded does not start', async (t) => {
  const { run, folder, lines, started, change } = await bench(t, sendsNothing);
  const [item] = EXPERIMENT.cases;
  await change({ ...EXPERIMENT, cases: [{ ...item, claims: [item!.claims[0], item!.claims[0]] }] });
  assert.equal(await run('run', folder, '--stand-in'), 1);
  assert.match(lines.at(-1) ?? '', /nothing was started: charts asks for not-invented twice/);
  assert.deepEqual(started, []);
});

test('a paid attempt that breaks off counts at its highest price, and the record is kept', async (t) => {
  let calls = 0;
  const table = await bench(t, async () => {
    calls += 1;
    if (calls === 1) {
      throw new Error('spawn failed');
    }
    return { exitCode: null, output: '', lastError: '' };
  });
  assert.equal(await table.run('run', table.folder, '--confirm-cost', await digestOf(table)), 1);
  const { record, folder } = await table.record();
  assert.deepEqual(record.attempts.map((attempt) => [attempt.status, attempt.failure?.code]), [['not_run', 'not_run'], ['crashed', 'exit_killed']]);
  for (const { costs } of record.attempts) {
    assert.ok(costs.model_at_most_usd > 0.1);
    assert.equal(costs.model_paid_usd, null);
  }
  assert.match(table.lines.join('\n'), /at most \$0\.\d+\. The provider's bill decides/);
  assert.equal((await readFile(join(folder, 'attempts.jsonl'), 'utf8')).trim().split('\n').length, 2);
});

test('a failed request without a usage report is not free', async (t) => {
  const refusing: typeof fetch = async () => new Response('{"type":"error","error":{"type":"invalid_request_error","message":"no"}}', { status: 400 });
  const table = await bench(t, inThisProcess(refusing));
  assert.equal(await table.run('run', table.folder, '--confirm-cost', await digestOf(table)), 1);
  const [first] = (await table.record()).record.attempts;
  assert.equal(first?.status, 'crashed');
  assert.ok(first.costs.model_at_most_usd > first.costs.model_estimated_usd);
});

test('a stop while the input is copied starts nothing', async (t) => {
  const { folder, environment, started } = await bench(t, sendsNothing);
  let looks = 0;
  await experimentCommand(['run', folder, '--stand-in'], { ...environment, isStopped: () => (looks += 1) > 1 });
  assert.deepEqual(started, []);
});

test('when the code changes during a run, that attempt and the rest do not count', async (t) => {
  const { folder, environment, started, record: read } = await bench(t, sendsNothing);
  let reads = 0;
  const readCode = async () => ({ commit: ((reads += 1) > 1 ? 'b' : 'a').repeat(40), branch: 'main', changes: null });
  assert.equal(await experimentCommand(['run', folder, '--stand-in'], { ...environment, readCode }), 1);
  assert.deepEqual((await read()).record.attempts.map((attempt) => attempt.failure?.message), ['The code changed during the run.', 'The code changed during the run.']);
  assert.equal(started.length, 1);
});

test('an input folder that is a link is refused', async (t) => {
  const { run, folder, lines } = await bench(t, sendsNothing);
  await rename(join(folder, 'charts-input'), join(folder, 'elsewhere'));
  await symlink(join(folder, 'elsewhere'), join(folder, 'charts-input'));
  assert.equal(await run('run', folder, '--stand-in'), 1);
  assert.match(lines.at(-1) ?? '', /or it is a link to one/);
});

test('changed statements are noticed before a review', async (t) => {
  const { run, folder, lines, record: read } = await bench(t, sendsNothing);
  await run('run', folder, '--stand-in');
  const { folder: runFolder } = await read();
  await writeFile(join(runFolder, 'experiment.json'), JSON.stringify(EXPERIMENT).replace('cheese', 'sugar'));
  assert.equal(await run('review', runFolder), 1);
  assert.match(lines.at(-1) ?? '', /is not the file that the run made/);
});

test('the run does not show the marks, and the report does', async (t) => {
  const { run, folder, lines, record: read } = await bench(t, sendsNothing);
  await run('run', folder, '--stand-in');
  assert.doesNotMatch(lines.join('\n'), /says-zebra/);
  await run('show', (await read()).folder);
  assert.match(lines.join('\n'), /says-zebra: 0 met, 2 not met/);
});

test('two versions from two commits can be compared', async (t) => {
  const { run, folder, environment, record: read } = await bench(t, sendsNothing);
  await run('run', folder, '--stand-in');
  const { folder: baseline } = await read();
  const readCode = async () => ({ commit: 'b'.repeat(40), branch: 'better', changes: null });
  await experimentCommand(['run', folder, '--stand-in', '--candidate'], { ...environment, readCode });
  const candidate = (await readdir(join(folder, 'runs'))).map((runId) => join(folder, 'runs', runId)).find((path) => path !== baseline);
  const { exitCode, lines } = await compareCommand([baseline, candidate!]);
  assert.equal(exitCode, 0, lines.join('\n'));
});

test('an input that changes during the run is not tried', async (t) => {
  const table = await bench(t, sendsNothing);
  const changing: CommandRunner = async (args, options) => {
    const result = await sendsNothing(args, options);
    const path = join(table.folder, 'charts-input', 'deck.json');
    await writeFile(path, `${await readFile(path, 'utf8')} `);
    return result;
  };
  assert.equal(await experimentCommand(['run', table.folder, '--stand-in'], { ...table.environment, runCommand: changing }), 1);
  const [first, second] = (await table.record()).record.attempts;
  assert.equal(first?.status, 'finished');
  assert.deepEqual([second?.status, second?.failure?.message], ['not_run', 'The input of charts changed during the run.']);
});

test('when git fails, the finished attempt counts and the run stops', async (t) => {
  const { folder, environment, record: read } = await bench(t, sendsNothing);
  let reads = 0;
  const readCode = async () => {
    reads += 1;
    if (reads > 1) {
      throw new Error('git failed');
    }
    return { commit: 'a'.repeat(40), branch: 'main', changes: null };
  };
  await experimentCommand(['run', folder, '--stand-in'], { ...environment, readCode });
  assert.deepEqual((await read()).record.attempts.map((attempt) => attempt.status), ['finished', 'not_run']);
});

test('a plan that was written before the command was killed counts', async (t) => {
  const { run, folder, record: read } = await bench(t, async (args, options) => ({ ...(await sendsNothing(args, options)), exitCode: null }));
  assert.equal(await run('run', folder, '--stand-in'), 0);
  assert.equal((await read()).record.attempts[0]?.marks.length, 2);
});

test('a reviewer name that could not be read back is refused at once', async (t) => {
  const { run, folder, lines, record: read } = await bench(t, sendsNothing, ['n', 'y', 'q']);
  await run('run', folder, '--stand-in');
  assert.equal(await run('review', (await read()).folder, '--reviewer', 'x'.repeat(81)), 1);
  assert.match(lines.at(-1) ?? '', /80 characters at most/);
});

// The real program, with the free stand-in. Its home folder is empty, so nothing is traced.
function startProgram(folder: string) {
  const main = new URL('./experiment-main.ts', import.meta.url).pathname;
  const env = { PATH: process.env.PATH, HOME: folder };
  return spawn(process.execPath, [main, 'run', folder, '--stand-in'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
}

test('the real program finishes its record when nobody reads its output', async (t) => {
  const { folder, record: read } = await bench(t, sendsNothing);
  const child = startProgram(folder);
  child.stdout.destroy();
  const [exitCode] = await once(child, 'close');
  assert.equal(exitCode, 0);
  assert.deepEqual((await read()).record.attempts.map((attempt) => attempt.status), ['finished', 'finished']);
});

test('the real program writes its record after Ctrl-C', async (t) => {
  const { folder, change, record: read } = await bench(t, sendsNothing);
  await change({ ...EXPERIMENT, repeats: 9 });
  const child = startProgram(folder);
  await once(child.stdout, 'data');
  child.kill('SIGINT');
  child.stdout.resume();
  const [exitCode] = await once(child, 'close');
  assert.equal(exitCode, 1);
  const { attempts } = (await read()).record;
  assert.equal(attempts[0]?.status, 'finished');
  assert.equal(attempts.at(-1)?.failure?.message, 'The run was stopped.');
});

const STORY_EXPERIMENT = {
  ...EXPERIMENT,
  cases: [{ ...EXPERIMENT.cases[0], command: { name: 'story', audience: 'executive', outcome: '-- decide what to do next' } }],
};

test('the story step is priced, rehearsed and reviewed like a plan', async (t) => {
  const { run, folder, lines, change, started, record: read } = await bench(t, sendsNothing, ['n', 'n', 'n', 'q']);
  await change(STORY_EXPERIMENT);
  assert.equal(await run('price', folder), 0, lines.join('\n'));
  assert.match(lines.join('\n'), /Total: about \$0\.\d+, at most \$\d\.\d+/);
  assert.equal(await run('run', folder, '--stand-in'), 0, lines.join('\n'));
  assert.deepEqual(started[0]?.slice(2), ['--audience=executive', '--outcome=-- decide what to do next', '--stand-in']);
  const { record, folder: runFolder } = await read();
  assert.deepEqual(record.version_tested.prompts.map((prompt) => prompt.name), ['story.select', 'story.propose', 'story.check']);
  assert.ok(record.attempts[0]?.artifacts.some((artifact) => artifact.path.endsWith('/story.json')));
  assert.deepEqual(record.attempts[0]?.marks[1]?.found, { pick_evidence: false });
  lines.length = 0;
  assert.equal(await run('review', runFolder), 0);
  assert.match(lines.at(-1) ?? '', /Saved 2 answers/);
});

test('a failed paid story counts at its highest price', async (t) => {
  const refusing: typeof fetch = async () => new Response('{"type":"error","error":{"type":"invalid_request_error","message":"no"}}', { status: 400 });
  const table = await bench(t, inThisProcess(refusing));
  await table.change(STORY_EXPERIMENT);
  assert.equal(await table.run('run', table.folder, '--confirm-cost', await digestOf(table)), 1);
  const { record } = await table.record();
  assert.deepEqual(record.attempts.map((attempt) => [attempt.status, attempt.failure?.step]), [['crashed', 'pick_evidence'], ['crashed', 'pick_evidence']]);
  assert.ok(record.attempts[0]!.costs.model_at_most_usd > 0);
  assert.ok(record.version_tested.models.every((model) => model.step.startsWith('story.')));
});

test('a paid story is recorded with its cost, at the price that the command itself shows', async (t) => {
  const fake = createFakeAnthropicFetch((body) => {
    const isSecondReading = body.messages[0].content[0].text.startsWith('You check the claims');
    const reply = isSecondReading ? verdictsFor(['title', 's1', 's1_1', 's2', 's2_1']) : exampleReply();
    return { text: JSON.stringify(reply), usage: { input_tokens: 1_000, output_tokens: 200 } };
  });
  const table = await bench(t, inThisProcess(fake.fetch));
  const input = join(table.folder, 'charts-input');
  await rm(join(input, 'deck.json'));
  await writeFile(join(input, 'source.json'), JSON.stringify(exampleMaterial()));
  await table.change({ ...EXPERIMENT, cases: [{ ...EXPERIMENT.cases[0], command: { name: 'story', ...EXAMPLE_REQUEST } }] });
  assert.equal(await table.run('run', table.folder, '--confirm-cost', await digestOf(table)), 0, table.lines.join('\n'));
  const { record } = await table.record();
  for (const { status, tokens, costs } of record.attempts) {
    assert.deepEqual([status, tokens], ['finished', { input: 2_000, output: 400 }]);
    assert.ok(costs.model_estimated_usd > 0 && costs.model_at_most_usd >= costs.model_estimated_usd);
  }
  const preview = await previewStory(input, EXAMPLE_REQUEST);
  assert.equal(preview.status === 'ready' && preview.digest, table.started[0]?.at(-1));
});
