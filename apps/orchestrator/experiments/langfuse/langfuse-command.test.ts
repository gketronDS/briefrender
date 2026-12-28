// The command is tested against a fake server on this machine only. No real Langfuse server has
// received these requests.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FIXTURE_DECKS_DIR } from '../../../media-executor/src/testing/fixture-decks.ts';
import { startFakeLangfuse } from '../../evaluation/testing/fake-langfuse.ts';
import type { FakeAnswer, FakeLangfuse, ReceivedRequest, ReceivedSpan } from '../../evaluation/testing/fake-langfuse.ts';
import type { TrackingChoice } from '../../gateway/langfuse-setup.ts';
import { readRunRecord, saveRunRecord } from '../record-files.ts';
import type { PersonReview } from '../person-review.ts';
import type { RunRecord } from '../run-record.ts';
import { changeMarks, crash, sampleRun, writeSampleArtifact } from '../testing/sample-run.ts';
import { langfuseCommand } from './langfuse-command.ts';

const SECRET_KEY = 'sk-lf-made-up';
const KEYS = { LANGFUSE_PUBLIC_KEY: 'pk-lf-made-up', LANGFUSE_SECRET_KEY: SECRET_KEY };
const EXPERIMENT_MAIN = fileURLToPath(new URL('../experiment-main.ts', import.meta.url));
const REFUSE_LANGFUSE = new URL('../../gateway/testing/refuse-langfuse.ts', import.meta.url).href;

type PersonMark = PersonReview['marks'][number];

// Two cases and two attempts each; every attempt has a trace.
function smallRun(change: (record: RunRecord) => void = () => {}): RunRecord {
  const record = sampleRun('candidate');
  record.exam.cases = record.exam.cases.slice(0, 2);
  record.exam.repeats = 2;
  record.attempts = record.attempts.filter((item) => ['case-1', 'case-2'].includes(item.case_id) && item.attempt <= 2);
  record.attempts.forEach((item, index) => (item.trace_id = String(index + 1).repeat(32)));
  change(record);
  return record;
}

async function savedRun(t: TestContext, record: RunRecord): Promise<string> {
  const results = await mkdtemp(join(tmpdir(), 'briefrender-scores-'));
  t.after(() => rm(results, { recursive: true, force: true }));
  await writeSampleArtifact(results, record);
  return saveRunRecord(results, record);
}

function personMark(changes: Partial<PersonMark> = {}): PersonMark {
  return { case_id: 'case-1', attempt: 1, claim_id: 'json_default', outcome: 'not_met', comment: null, correction: null, video_seconds: null, ...changes };
}

async function addReview(folder: string, marks: PersonMark[], changes: Partial<PersonReview> = {}, file = 'review.json'): Promise<void> {
  const reading = await readRunRecord(folder);
  assert.ok(reading.status === 'read');
  const review: PersonReview = { schema_version: 1, run_id: reading.record.run_id, record_sha256: reading.sha256, reviewer: 'owner', reviewed_at: '2026-12-28T09:00:00Z', was_blind: true, marks, ...changes };
  await mkdir(join(folder, 'reviews'), { recursive: true });
  await writeFile(join(folder, 'reviews', file), JSON.stringify(review));
}

async function startServer(t: TestContext, override?: (request: ReceivedRequest) => FakeAnswer | null): Promise<FakeLangfuse> {
  const server = await startFakeLangfuse(override);
  t.after(() => server.close());
  return server;
}

async function send(args: string[], env: Record<string, string>, trackingChoice: TrackingChoice = { kind: 'on' }) {
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const exitCode = await langfuseCommand(args, io, { env, trackingChoice, fetch });
  return { exitCode, stdout, stderr };
}

const sendTo = (server: FakeLangfuse, folder: string) => send([folder], { ...KEYS, LANGFUSE_BASE_URL: server.baseUrl });

// The scores of one trace, by name.
function valuesOf(server: FakeLangfuse, traceId: string): Record<string, unknown> {
  const own = [...server.scores.values()].filter((score) => score.traceId === traceId);
  return Object.fromEntries(own.map(({ name, value }) => [name, value]));
}

function attributesOf(span: ReceivedSpan): Record<string, string | undefined> {
  return Object.fromEntries(span.attributes.map(({ key, value }) => [key, value.stringValue]));
}

const FIRST_TRACE = '1'.repeat(32);

test('an attempt gets a score per decided mark, its shares with their counts, and its costs apart', async (t) => {
  const server = await startServer(t);
  const record = smallRun((run) => changeMarks(run, 'case-1', [1], 'csv_default', { outcome: 'not_met' }));
  const { exitCode, stdout, stderr } = await sendTo(server, await savedRun(t, record));
  assert.equal(exitCode, 0, stderr);
  assert.deepEqual(valuesOf(server, FIRST_TRACE), {
    'rehearsal / summary / finished': 1,
    'rehearsal / code / claim_words / json_default': 1,
    'rehearsal / code / claim_words / csv_default': 0,
    'rehearsal / summary / code / decided': 2,
    'rehearsal / summary / code / not_decided': 0,
    'rehearsal / summary / code / critical_decided': 1,
    'rehearsal / summary / code / critical_not_decided': 0,
    'rehearsal / summary / code / critical_failures': 1,
    'rehearsal / summary / code / share_met': 0.5,
    'rehearsal / cost / model_estimated_usd': 0.01,
    'rehearsal / cost / model_at_most_usd': 0.01,
    'rehearsal / cost / model_paid_usd': 0,
  });
  const mark = [...server.scores.values()].find((score) => score.name.endsWith('claim_words / csv_default'));
  assert.equal(mark?.dataType, 'BOOLEAN');
  assert.equal(mark?.environment, 'stand-in');
  assert.deepEqual(mark?.metadata, {
    run_id: record.run_id, experiment_id: record.experiment_id, variant: 'candidate', kind: 'rehearsal', commit: 'b'.repeat(40), case_id: 'case-1', case_version: 1, case_approved: true, attempt: 1,
    evaluator: 'claim_words', evaluator_version: '1', evaluator_kind: 'code',
    claim_id: 'csv_default', dimension: 'factual_accuracy', capability: 'conflict_resolution', critical: true, is_opinion: false,
  });
  for (const place of [server.baseUrl, `session ${record.experiment_id}`, 'variant = candidate', 'environment = stand-in']) {
    assert.ok(stdout.includes(place), stdout);
  }
});

test('a real run has no rehearsal in its names, and a cost that is not known is not sent', async (t) => {
  const server = await startServer(t);
  const record = smallRun((run) => {
    run.kind = 'real';
    run.attempts.forEach((item) => (item.costs.model_paid_usd = null));
  });
  await sendTo(server, await savedRun(t, record));
  const names = Object.keys(valuesOf(server, FIRST_TRACE));
  assert.ok(names.includes('code / claim_words / json_default'));
  assert.ok(!names.some((name) => name.includes('rehearsal') || name.includes('paid_usd')));
  assert.ok([...server.scores.values()].every((score) => score.environment === 'paid'));
});

test('an opinion is a score of its own, and an undecided mark without one is only counted', async (t) => {
  const server = await startServer(t);
  const record = smallRun((run) => {
    run.exam.evaluators.push({ kind: 'ai_judge', name: 'judge', version: '3', sha256: 'f'.repeat(64), provider: 'none', model: 'other', settings: {}, counts_as: 'opinion' });
    changeMarks(run, 'case-1', [1], 'json_default', { outcome: 'undecided', evaluator: 'judge', opinion: 'not_met' });
    changeMarks(run, 'case-1', [1], 'csv_default', { outcome: 'undecided', evaluator: null });
  });
  const { stdout } = await sendTo(server, await savedRun(t, record));
  const values = valuesOf(server, FIRST_TRACE);
  assert.equal(values['rehearsal / opinion / judge / json_default'], 0);
  assert.deepEqual(Object.keys(values).filter((name) => name.includes('_default')), ['rehearsal / opinion / judge / json_default']);
  assert.equal(values['rehearsal / summary / ai_judge / decided'], 0);
  assert.equal(values['rehearsal / summary / ai_judge / not_decided'], 2);
  assert.ok(!Object.keys(values).some((name) => name.endsWith('share_met')));
  assert.match(stdout, /1 mark is undecided and has no opinion/);
});

// The scores of the first attempt whose name ends with this, by name.
function detailsOf(server: FakeLangfuse, nameEnd: string): Record<string, unknown> {
  const found = [...server.scores.values()].find((score) => score.traceId === FIRST_TRACE && score.name.endsWith(nameEnd));
  return (found?.metadata ?? assert.fail(`no score ends with ${nameEnd}`)) as Record<string, unknown>;
}

test('critical failures are left out when no critical claim was decided, and otherwise say what they rest on', async (t) => {
  const server = await startServer(t);
  // csv_default is the critical claim of each case. The evaluator decides it in one case only.
  const record = smallRun((run) => changeMarks(run, 'case-1', [1], 'csv_default', { outcome: 'undecided', evaluator: null }));
  const folder = await savedRun(t, record);
  await addReview(folder, [personMark()]);
  await sendTo(server, folder);
  const undecided = valuesOf(server, FIRST_TRACE);
  for (const who of ['code', 'person / owner']) {
    assert.equal(undecided[`rehearsal / summary / ${who} / critical_failures`], undefined, who);
    assert.equal(undecided[`rehearsal / summary / ${who} / critical_decided`], 0, who);
    assert.equal(undecided[`rehearsal / summary / ${who} / critical_not_decided`], 1, who);
  }
  const ofCase2 = [...server.scores.values()].find((score) => score.traceId === '3'.repeat(32) && score.name.endsWith('/ critical_failures'));
  assert.equal(ofCase2?.value, 0);
  const { critical_decided, critical_not_decided } = ofCase2?.metadata as Record<string, unknown>;
  assert.deepEqual({ critical_decided, critical_not_decided }, { critical_decided: 1, critical_not_decided: 0 });
});

test("a person's scores say whether the review was blind, and seeing once is remembered", async (t) => {
  const server = await startServer(t);
  const folder = await savedRun(t, smallRun());
  await addReview(folder, [personMark(), personMark({ claim_id: 'csv_default' })], {}, 'a.json');
  await sendTo(server, folder);
  assert.equal(detailsOf(server, 'person / owner / json_default').was_blind, true);
  assert.equal(detailsOf(server, 'person / owner / share_met').was_blind, true);
  assert.ok(!('was_blind' in detailsOf(server, 'claim_words / json_default')));

  await addReview(folder, [personMark()], { was_blind: false, reviewed_at: '2026-12-28T10:00:00Z' }, 'b.json');
  await addReview(folder, [personMark()], { reviewed_at: '2026-12-28T11:00:00Z' }, 'c.json');
  await sendTo(server, folder);
  assert.equal(detailsOf(server, 'person / owner / json_default').was_blind, false);
  assert.equal(detailsOf(server, 'person / owner / csv_default').was_blind, true);
  // A share is blind only when every mark in it is.
  assert.equal(detailsOf(server, 'person / owner / share_met').was_blind, false);
});

test('every score says whether a person approved what the case expects', async (t) => {
  const server = await startServer(t);
  await sendTo(server, await savedRun(t, smallRun((run) => (run.exam.cases[0]!.approved = false))));
  const seen = new Set(
    [...server.scores.values()].map(({ metadata }) => {
      const { case_id, case_approved } = metadata as Record<string, unknown>;
      return `${case_id} ${case_approved}`;
    }),
  );
  assert.deepEqual([...seen].sort(), ['case-1 false', 'case-2 true']);
});

test('two attempts that name one trace are refused, and nothing is sent', async (t) => {
  const server = await startServer(t);
  const folder = await savedRun(t, smallRun((run) => (run.attempts[2]!.trace_id = run.attempts[0]!.trace_id)));
  const { exitCode, stdout, stderr } = await sendTo(server, folder);
  assert.deepEqual([exitCode, stdout], [1, '']);
  assert.equal(stderr, 'case-1 attempt 1 and case-2 attempt 1 name the same trace, so their scores would be mixed. Nothing was sent.\n');
  assert.equal(server.received.length, 0);
});

test('what people think stands beside the automatic mark, each reviewer apart', async (t) => {
  const server = await startServer(t);
  const folder = await savedRun(t, smallRun());
  await addReview(folder, [personMark()], {}, 'a.json');
  await addReview(folder, [personMark({ outcome: 'met' })], { reviewer: 'second reader' }, 'b.json');
  await sendTo(server, folder);
  const values = valuesOf(server, FIRST_TRACE);
  assert.equal(values['rehearsal / code / claim_words / json_default'], 1);
  assert.equal(values['rehearsal / person / owner / json_default'], 0);
  const second = Object.keys(values).filter((name) => /^rehearsal \/ person \/ second_reader-[0-9a-f]{8} \/ json_default$/.test(name));
  assert.deepEqual(second.map((name) => values[name]), [1]);
  assert.equal(values['rehearsal / summary / person / owner / share_met'], 0);
  assert.equal(values['rehearsal / summary / person / owner / not_decided'], 1);
});

test('sending again doubles nothing, and a changed review replaces its own score on another day too', async (t) => {
  const server = await startServer(t);
  const folder = await savedRun(t, smallRun());
  await sendTo(server, folder);
  const scores = server.scores.size;
  await sendTo(server, folder);
  assert.equal(server.scores.size, scores);

  await addReview(folder, [personMark()], {}, 'b.json');
  await sendTo(server, folder);
  const withReview = server.scores.size;
  assert.ok(withReview > scores);
  // A later file of the same reviewer counts, whatever the files are called.
  await addReview(folder, [personMark({ outcome: 'met' })], { reviewed_at: '2027-01-15T09:00:00Z' }, 'a.json');
  await sendTo(server, folder);
  assert.equal(server.scores.size, withReview);
  assert.equal(valuesOf(server, FIRST_TRACE)['rehearsal / person / owner / json_default'], 1);
});

test('a crashed attempt is marked as not finished and gets no share', async (t) => {
  const server = await startServer(t);
  await sendTo(server, await savedRun(t, smallRun((run) => crash(run.attempts[1]!))));
  const values = valuesOf(server, '2'.repeat(32));
  assert.equal(values['rehearsal / summary / finished'], 0);
  assert.ok(!Object.keys(values).some((name) => name.endsWith('share_met')));
});

test('only scores are sent: no dataset, and nothing is added to a trace', async (t) => {
  const server = await startServer(t);
  await sendTo(server, await savedRun(t, smallRun()));
  assert.deepEqual(server.received.map(({ method, path }) => `${method} ${path}`), ['POST /api/public/scores']);
});

test('every score says which attempt of which version it belongs to', async (t) => {
  const server = await startServer(t);
  const record = smallRun((run) => crash(run.attempts[1]!));
  const folder = await savedRun(t, record);
  await addReview(folder, [personMark()]);
  await sendTo(server, folder);
  for (const { name, traceId, metadata } of server.scores.values()) {
    const { case_id, attempt } = record.attempts.find((item) => item.trace_id === traceId)!;
    const { variant, kind, commit, case_id: scoreCase, attempt: scoreAttempt } = metadata as Record<string, unknown>;
    assert.deepEqual({ variant, kind, commit, case_id: scoreCase, attempt: scoreAttempt }, { variant: 'candidate', kind: 'rehearsal', commit: 'b'.repeat(40), case_id, attempt }, name);
  }
});

test('attempts without a trace and attempts that did not run are named, and send nothing', async (t) => {
  const server = await startServer(t);
  const record = smallRun((run) => {
    run.attempts[0]!.trace_id = null;
    Object.assign(run.attempts[1]!, { status: 'not_run', trace_id: null, marks: [], failure: { step: null, code: 'not_run', message: 'Stopped.' } });
  });
  const { exitCode, stdout } = await sendTo(server, await savedRun(t, record));
  assert.equal(exitCode, 0);
  assert.match(stdout, /1 attempt has no trace, .*: case-1 attempt 1\./);
  assert.match(stdout, /1 attempt was not run, .*: case-1 attempt 2\./);
  assert.match(stdout, /can arrive before its trace/);
  assert.deepEqual(new Set([...server.scores.values()].map((score) => score.traceId)), new Set(['3'.repeat(32), '4'.repeat(32)]));
});

test('a run without any trace sends nothing and is no error', async (t) => {
  const server = await startServer(t);
  const { exitCode, stdout } = await sendTo(server, await savedRun(t, smallRun((run) => run.attempts.forEach((item) => (item.trace_id = null)))));
  assert.equal(exitCode, 0);
  assert.match(stdout, /4 attempts have no trace/);
  assert.match(stdout, /Nothing was sent\./);
  assert.equal(server.received.length, 0);
});

test('no word of a reason, a comment, a correction, a failure or the question is ever sent', async (t) => {
  const server = await startServer(t);
  const record = smallRun((run) => {
    run.question.text = 'UNMISTAKABLE question';
    run.version_tested.branch = 'UNMISTAKABLE branch';
    changeMarks(run, 'case-1', [1], 'json_default', { why: 'UNMISTAKABLE why' });
    changeMarks(run, 'case-2', [1], 'json_default', { why: 'UNMISTAKABLE undecided', outcome: 'undecided' });
    crash(run.attempts[1]!);
    run.attempts[1]!.failure!.message = 'UNMISTAKABLE failure';
  });
  const folder = await savedRun(t, record);
  await addReview(folder, [personMark({ comment: 'UNMISTAKABLE comment', correction: 'UNMISTAKABLE correction' })]);
  const { exitCode, stdout } = await sendTo(server, folder);
  assert.equal(exitCode, 0);
  assert.ok(server.scores.size > 0);
  assert.doesNotMatch(JSON.stringify(server.received) + stdout, /UNMISTAKABLE/i);
});

test('many scores go in batches of at most 100', async (t) => {
  const server = await startServer(t);
  const record = sampleRun('baseline');
  record.attempts.forEach((item, index) => (item.trace_id = index.toString(16).padStart(32, '0')));
  await sendTo(server, await savedRun(t, record));
  const sizes = server.received.filter(({ path }) => path === '/api/public/scores').map(({ body }) => (body as unknown[]).length);
  assert.deepEqual(sizes, [100, 100, 88]);
  assert.equal(server.scores.size, 288);
});

test('a sending that takes long says how far it is', async (t) => {
  const server = await startServer(t);
  const folder = await savedRun(t, smallRun());
  let time = 0;
  t.mock.method(performance, 'now', () => (time += 3_000));
  const { stdout } = await sendTo(server, folder);
  assert.match(stdout, /Still sending: 48 scores so far\./);
});

const failures: [name: string, answer: FakeAnswer, expected: RegExp][] = [
  ['the keys are wrong', { status: 401, body: SECRET_KEY }, /did not accept the keys \(HTTP 401\)\. 0 scores/],
  ['the server is too old for a list of scores', { status: 400, body: SECRET_KEY }, /answered with HTTP 400\. 0 scores/],
  ['the server redirects', { status: 307, headers: { location: 'http://127.0.0.1:1/' } }, /HTTP 307/],
  ['another program answers', { status: 200, body: '{}' }, /not the answer of a Langfuse server/],
  ['some scores are rejected', { status: 207, body: `{"accepted":46,"rejected":2,"errors":[{"message":"${SECRET_KEY}"}]}` }, /did not take 2 scores\. 46 scores arrived/],
  ['the counts are impossible', { status: 207, body: '{"accepted":49,"rejected":-1,"errors":[]}' }, /not the answer of a Langfuse server/],
];

for (const [name, answer, expected] of failures) {
  test(`when ${name}, one sentence says what arrived and that repeating is safe`, async (t) => {
    const server = await startServer(t, (request) => (request.path === '/api/public/scores' ? answer : null));
    const { exitCode, stderr } = await sendTo(server, await savedRun(t, smallRun()));
    assert.equal(exitCode, 1);
    assert.match(stderr, expected);
    assert.match(stderr, /Sending again is safe\.\n$/);
    assert.ok(!stderr.includes(SECRET_KEY) && stderr.split('\n').length === 2, stderr);
  });
}

const refusals: [name: string, env: Record<string, string>, expected: RegExp, choice?: TrackingChoice][] = [
  ['tracking is off', KEYS, /Tracking is turned off/, { kind: 'off' }],
  ['no server is set up', {}, /No Langfuse server is set up/],
  ['the address is in the cloud', { ...KEYS, LANGFUSE_BASE_URL: 'https://cloud.langfuse.com' }, /Langfuse's cloud/],
  ['records are only saved', { BRIEFRENDER_TRACE_STORE: '/somewhere' }, /only saved here/],
];

for (const [name, env, expected, choice] of refusals) {
  test(`nothing is sent when ${name}`, async (t) => {
    const { exitCode, stderr } = await send([await savedRun(t, smallRun())], env, choice);
    assert.equal(exitCode, 1);
    assert.match(stderr, expected);
    assert.match(stderr, /Nothing was sent\.\n$/);
  });
}

test('a changed record and a review that does not fit are refused before anything is sent', async (t) => {
  const server = await startServer(t);
  const folder = await savedRun(t, smallRun());
  await addReview(folder, [personMark({ claim_id: 'no_such_claim' })]);
  const unknown = await sendTo(server, folder);
  assert.match(unknown.stderr, /something that the run does not hold/);
  await writeFile(join(folder, 'reviews', 'review.json'), '{}');
  assert.match((await sendTo(server, folder)).stderr, /review\.json is not valid/);
  await writeFile(join(folder, 'record.json'), '{}');
  const changed = await sendTo(server, folder);
  assert.equal(changed.exitCode, 1);
  assert.match(changed.stderr, /was changed after it was written\. Nothing was sent\.\n$/);
  assert.equal(server.received.length, 0);
});

test('a wrong command line prints the usage', async () => {
  for (const args of [[], ['--all'], ['a', 'b']]) {
    const { exitCode, stderr } = await send(args, {});
    assert.equal(exitCode, 2);
    assert.match(stderr, /^Usage: npm run experiment -- langfuse <run folder>\n$/);
  }
});

// ── The real commands ────────────────────────────────────────────────────────

const CLAIM = { dimension: 'factual_accuracy', capability: 'obeys_source' };
const CASE = {
  version: 1, family: 'charts', split: 'trial', approved: false, content_in_traces: false, input: 'charts-input',
  claims: [{ ...CLAIM, id: 'says-zebra', statement: 'A zebra is in the chart', wanted: 'present', critical: false, exact: [['zebra']] }],
};
const EXPERIMENT = {
  schema_version: 1,
  experiment_id: '6a1f0a2e-6f0b-4c1e-9d55-0d8a4f6f2b11',
  question: { text: 'Is anything made up?', decides: 'factual_accuracy', smallest_change_that_matters: 0.1 },
  repeats: 2,
  cases: [
    { ...CASE, id: 'charts', command: { name: 'plan' } },
    { ...CASE, id: 'charts-story', command: { name: 'story', audience: 'executive', outcome: 'decide what to do next' } },
  ],
};

function runMain(args: string[], env: Record<string, string>, nodeArgs: string[] = []): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [...nodeArgs, EXPERIMENT_MAIN, ...args], { env: { PATH: process.env.PATH, ...env } }, (error, stdout, stderr) =>
      resolve({ exitCode: error === null ? 0 : Number(error.code), stdout, stderr }),
    );
  });
}

test('a rehearsal and then this command put the scores on the traces that the rehearsal sent', async (t) => {
  const server = await startServer(t);
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-scores-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await mkdir(join(folder, 'charts-input'));
  await copyFile(join(FIXTURE_DECKS_DIR, 'charts.deck.json'), join(folder, 'charts-input', 'deck.json'));
  await writeFile(join(folder, 'experiment.json'), JSON.stringify(EXPERIMENT));
  const env = { ...KEYS, HOME: folder, LANGFUSE_BASE_URL: server.baseUrl };

  const run = await runMain(['run', folder, '--stand-in'], env);
  assert.equal(run.exitCode, 0, run.stdout + run.stderr);
  const traces = new Set([...server.spans.values()].map((span) => span.traceId));
  assert.equal(traces.size, 4);
  const [runId] = await readdir(join(folder, 'runs'));
  const runFolder = join(folder, 'runs', runId!);

  const off = await runMain(['langfuse', runFolder], { ...env, DO_NOT_TRACK: '1' }, ['--import', REFUSE_LANGFUSE]);
  assert.equal(off.exitCode, 1);
  assert.equal(off.stderr, 'Tracking is turned off, and that also turns off pushing to Langfuse. Nothing was sent.\n');
  assert.equal(server.scores.size, 0);

  const sent = await runMain(['langfuse', runFolder], env);
  assert.equal(sent.exitCode, 0, sent.stderr);
  assert.deepEqual(new Set([...server.scores.values()].map((score) => score.traceId)), traces);
  // What the command says to filter by is on the traces that "plan" and "story" sent.
  for (const name of ['briefrender.plan', 'briefrender.story']) {
    const spans = [...server.spans.values()].filter((span) => span.name === name);
    assert.equal(spans.length, 2, name);
    for (const labels of spans.map(attributesOf)) {
      assert.equal(labels['session.id'], EXPERIMENT.experiment_id);
      assert.equal(labels['langfuse.trace.metadata.variant'], '"baseline"');
      assert.equal(labels['langfuse.environment'], 'stand-in');
    }
  }
  assert.ok(sent.stdout.includes(`session ${EXPERIMENT.experiment_id}`) && sent.stdout.includes('variant = baseline') && sent.stdout.includes('environment = stand-in'), sent.stdout);
});
