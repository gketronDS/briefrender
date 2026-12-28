// The `job` commands as a person types them, with a real database, a worker and a pretend AI
// service. No request leaves this computer.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Database } from '../../../packages/server/src/db/database.ts';
import { claimNextJob } from '../../../packages/server/src/jobs/claim-job.ts';
import type { JobState, JobView } from '../../../packages/server/src/jobs/job-types.ts';
import { readLatestJob } from '../../../packages/server/src/jobs/read-job.ts';
import { LOCAL_PRINCIPAL } from '../../../packages/server/src/ports.ts';
import { createProject } from '../../../packages/server/src/projects/create-project.ts';
import { openProject } from '../../../packages/server/src/projects/open-project.ts';
import { prepareVersion } from '../../../packages/server/src/projects/prepare-version.ts';
import { saveVersion } from '../../../packages/server/src/projects/save-version.ts';
import { letLeaseRunOut } from '../../../packages/server/src/testing/sample-jobs.ts';
import { createSampleProject } from '../../../packages/server/src/testing/sample-project.ts';
import type { SampleProject } from '../../../packages/server/src/testing/sample-project.ts';
import { createTestDatabase } from '../../../packages/server/src/testing/test-database.ts';
import type { TestDatabase } from '../../../packages/server/src/testing/test-database.ts';
import { readInputDeck, readReferenceRun } from '../../orchestrator/director/testing/reference-runs.ts';
import type { ReferenceRun } from '../../orchestrator/director/testing/reference-runs.ts';
import { createFakeAnthropicFetch } from '../../orchestrator/gateway/testing/fake-anthropic.ts';
import type { FakeAnswer } from '../../orchestrator/gateway/testing/fake-anthropic.ts';
import { PRACTICE_PLAN_JOB } from '../../orchestrator/jobs/practice-plan-job.ts';
import { runJobCommand } from '../src/job-command.ts';
import type { InterruptSignal } from '../src/plan-command.ts';
import { losingAnswers } from '../src/testing/project-jobs.ts';

const ANY_ID = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;
const POLL_MS = 10;

let testDatabase: TestDatabase;
let sample: SampleProject;
let reference: ReferenceRun;
let projectId: string;
// The stage that the pretend service refuses, as when it is overloaded.
let refusedStage: string | null;
let service: ReturnType<typeof createFakeAnthropicFetch>;
// Commands that have not ended. A test that fails halfway would leave its worker running.
const running = new Set<Running>();

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  sample = await createSampleProject(testDatabase.database);
  reference = await readReferenceRun('charts', 'standard');
});
after(async () => {
  await sample.remove();
  await testDatabase.drop();
});
beforeEach(async () => {
  refusedStage = null;
  service = createFakeAnthropicFetch((body): FakeAnswer => {
    const call = reference.calls.find(({ prompt }) => prompt === body.messages[0].content[0].text);
    assert.ok(call !== undefined, 'the pretend service was asked something new');
    if (call.stage === refusedStage) {
      return { status: 529 };
    }
    return { text: call.stage === 'annotate' ? (call.reply_text ?? '') : JSON.stringify(call.reply), usage: { input_tokens: 100, output_tokens: 20 } };
  });
  const prepared = prepareVersion({ deckJson: await readInputDeck('charts'), planJson: null, files: [] });
  assert.ok(prepared.status === 'ready');
  const created = await createProject(sample.services, LOCAL_PRINCIPAL, { name: randomUUID(), prepared: prepared.prepared, original: null });
  assert.ok(created.status === 'committed');
  projectId = created.value.projectId;
});
afterEach(async () => {
  running.forEach((command) => command.interrupt());
  await Promise.allSettled([...running].map(({ ended }) => ended));
  // A job that a test left would be the next test's oldest one.
  await testDatabase.database.write((sql) => sql.query("UPDATE jobs SET state = 'cancelled', lease_until = NULL, problem = NULL, ended_at = now()"));
});

interface Running {
  interrupt(): void;
  output(): string;
  ended: Promise<{ exitCode: number; stdout: string; stderr: string }>;
}

interface BeginOptions {
  withKey?: boolean;
  env?: Record<string, string>;
  wrapDatabase?: (database: Database) => Database;
}

// Starts `job <argv>`. The id of the project is replaced by a word in what it prints.
function begin(argv: string[], { withKey = false, env = {}, wrapDatabase }: BeginOptions = {}): Running {
  let stdout = '';
  let stderr = '';
  let listener: ((signal: InterruptSignal) => void) | null = null;
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const settings = { BRIEFRENDER_DATABASE_URL: testDatabase.url, BRIEFRENDER_OBJECTS_FOLDER: join(sample.folder, 'store') };
  const environment = {
    env: { ...settings, ...(withKey ? { ANTHROPIC_API_KEY: 'test-key-not-real' } : {}), ...env },
    fetch: service.fetch,
    onInterrupt: (heard: (signal: InterruptSignal) => void) => { listener = heard; return () => { listener = null; }; },
  };
  const readable = (text: string) => text.replaceAll(projectId, 'PROJECT').replaceAll(ANY_ID, 'ID');
  const ended = runJobCommand(argv, io, environment, { pollMs: POLL_MS, wrapDatabase }).then((exitCode) => ({ exitCode, stdout: readable(stdout), stderr: readable(stderr) }));
  const command: Running = { interrupt: () => listener?.('SIGINT'), output: () => stdout, ended: ended.finally(() => running.delete(command)) };
  running.add(command);
  return command;
}

const run = (argv: string[]) => begin(argv).ended;

async function latestJob(): Promise<JobView> {
  const job = await readLatestJob(testDatabase.database, LOCAL_PRINCIPAL, projectId);
  assert.ok(job !== null);
  return job;
}

async function until(isTrue: () => Promise<boolean> | boolean): Promise<void> {
  const giveUpAt = performance.now() + 30_000;
  while (!(await isTrue())) {
    assert.ok(performance.now() < giveUpAt, 'waited in vain');
    await sleep(POLL_MS);
  }
}

// Runs a worker until the job is in this state, and then presses Ctrl-C.
async function workUntil(state: JobState, options = { withKey: true }): Promise<string> {
  const worker = begin(['work'], options);
  await until(async () => (await latestJob()).state === state);
  worker.interrupt();
  const { exitCode, stdout } = await worker.ended;
  assert.equal(exitCode, 0);
  return stdout;
}

async function priceCode(): Promise<string> {
  const { exitCode, stdout } = await run(['plan', projectId]);
  assert.equal(exitCode, 0);
  const code = /--confirm-cost ([0-9a-f]{12})\n/.exec(stdout)?.[1];
  assert.ok(code !== undefined, stdout);
  return code;
}

test('a practice run is started, followed and saved without a key, a price or a request', { timeout: 60_000 }, async () => {
  const started = await run(['plan', projectId, '--stand-in']);
  assert.deepEqual(started, {
    exitCode: 0,
    stdout: 'Started. It goes on when you close this terminal.\nA worker has to be running. To start one, in another terminal: npm run cli -- job work\nTo watch it: npm run cli -- job follow PROJECT\n',
    stderr: '',
  });
  const following = begin(['follow', projectId]);
  const printed = await workUntil('succeeded', { withKey: false });
  assert.match(printed, /^This worker does free practice runs only\. ANTHROPIC_API_KEY is not set\..*\nWaiting for jobs\. Press Ctrl-C to stop\.\n/);
  assert.match(printed, /Job ID \(practice-plan\), attempt 1: started\.\nJob ID: succeeded\.\nStopping\. .*\nStopped\.\n$/);
  const { exitCode, stdout } = await following.ended;
  assert.equal(exitCode, 0);
  assert.equal(stdout, ['Done: Read the charts and tables', 'Done: Choose the story', 'Done: Write the narration', 'Done: Put the plan together',
    'The plan is saved as version 2. To open it: npm run cli -- project open PROJECT --version 2 --out <new folder>', ''].join('\n'));
  const opened = await openProject(sample.services, LOCAL_PRINCIPAL, { projectId });
  assert.ok(opened.status === 'opened' && opened.project.planText !== null);
  assert.match(opened.project.planText, /Written by the free stand-in, not by a model\./);
  assert.equal(service.requests.length, 0);
  assert.match((await run(['status', projectId])).stdout, /^Plan \(free practice run\): done\.\n  done    Read the charts and tables\n/);
});

test('practising twice gives the same plan, so the same version', { timeout: 60_000 }, async () => {
  for (const _time of ['first', 'second']) {
    await run(['plan', projectId, '--stand-in']);
    await workUntil('succeeded');
    assert.match((await run(['status', projectId])).stdout, /The plan is saved as version 2\./);
  }
});

test('a paid plan starts only with the code of its price, and a code is good for one plan', { timeout: 60_000 }, async () => {
  const wrong = await run(['plan', projectId, '--confirm-cost', '0123456789ab']);
  assert.equal(wrong.exitCode, 1);
  assert.match(wrong.stderr, /^This code does not fit: .* Nothing was started or sent\./);
  assert.equal(await readLatestJob(testDatabase.database, LOCAL_PRINCIPAL, projectId), null);

  const code = await priceCode();
  assert.equal(await priceCode(), code);
  assert.equal((await run(['plan', projectId, '--confirm-cost', code])).exitCode, 0);
  const again = await run(['plan', projectId, '--confirm-cost', code]);
  assert.match(again.stderr, /^A plan is already on its way for this project, so nothing was started\./);

  await workUntil('succeeded');
  const { stdout } = await run(['status', projectId]);
  assert.match(stdout, new RegExp(`\\nSent ${reference.calls.length} AI requests for \\$0\\.\\d{4}, of \\$\\d\\.\\d{4} approved\\.\\n`));
  assert.equal(service.requests.length, reference.calls.length);
  assert.match((await run(['plan', projectId, '--confirm-cost', code])).stderr, /^This code does not fit/);
});

test('two equal commands at the same moment start one paid plan', { timeout: 60_000 }, async () => {
  const code = await priceCode();
  await Promise.all([1, 2, 3].map(() => run(['plan', projectId, '--confirm-cost', code])));
  const rows = await testDatabase.database.readSnapshot((sql) => sql.query('SELECT id FROM jobs WHERE project_id = $1', [projectId]));
  assert.equal(rows.length, 1);
});

test('a worker without a key leaves a paid plan in the queue', { timeout: 60_000 }, async () => {
  await run(['plan', projectId, '--confirm-cost', await priceCode()]);
  const worker = begin(['work']);
  await until(() => worker.output().includes('free practice runs only'));
  await sleep(POLL_MS * 10);
  worker.interrupt();
  await worker.ended;
  assert.equal((await latestJob()).state, 'queued');
  assert.match((await run(['status', projectId])).stdout, /^Plan: waiting for a worker\.\nA worker that has ANTHROPIC_API_KEY set has to be running\./);
});

test('a refused request is sent again only with the code of what that can cost', { timeout: 60_000 }, async () => {
  await run(['plan', projectId, '--confirm-cost', await priceCode()]);
  refusedStage = 'outline';
  await workUntil('failed');
  refusedStage = null;
  const sentBefore = service.requests.length;

  const asked = await run(['resume', projectId]);
  assert.equal(asked.exitCode, 1);
  assert.match(asked.stderr, /^Nothing was sent\.\nGoing on sends 1 request again, for up to \$\d\.\d{4} more than you have approved\.\n/);
  assert.match((await run(['resume', projectId, '--confirm-cost', '0123456789ab'])).stderr, /^This code does not fit what would be sent again now\.\n/);
  assert.equal((await latestJob()).state, 'failed');

  const code = /--confirm-cost ([0-9a-f]{12})\n/.exec(asked.stderr)?.[1] ?? '';
  assert.match((await run(['resume', projectId, '--confirm-cost', code])).stdout, /^It goes on\.\n/);
  assert.match((await run(['resume', projectId, '--confirm-cost', code])).stdout, /^It is already going on\.\n/);
  await workUntil('succeeded');
  assert.equal(service.requests.length - sentBefore, reference.calls.filter(({ stage }) => stage !== 'annotate').length);
});

test('an answer that is missing after a crash is a question, and following it ends there', { timeout: 60_000 }, async () => {
  await run(['plan', projectId, '--confirm-cost', await priceCode()]);
  refusedStage = 'outline';
  await workUntil('failed');
  refusedStage = null;
  // As it would be if the worker had died while it waited for that answer.
  await testDatabase.database.write(async (sql) => {
    await sql.query("UPDATE job_model_calls SET state = 'sent', answer = NULL, settled_at = NULL WHERE state = 'failed'");
    await sql.query("UPDATE jobs SET state = 'running', problem = NULL, lease_until = now() - interval '1 second' WHERE project_id = $1", [projectId]);
  });
  const sentBefore = service.requests.length;
  await workUntil('needs_input');
  const { exitCode, stdout } = await run(['follow', projectId]);
  assert.equal(exitCode, 1);
  assert.match(stdout, /An AI request was sent and its answer never arrived.*\nGoing on sends 1 request again, .*\nTo agree and go on: .* --confirm-cost [0-9a-f]{12}\nTo give up, also what was already answered: npm run cli -- job stop PROJECT\n$/);
  assert.equal(service.requests.length, sentBefore);
  assert.equal((await run(['stop', projectId])).stdout, 'Stopped.\n');
});

test('Ctrl-C ends the following and not the work', { timeout: 60_000 }, async () => {
  await run(['plan', projectId, '--stand-in']);
  const following = begin(['follow', projectId]);
  await sleep(POLL_MS * 20);
  following.interrupt();
  assert.deepEqual(await following.ended, { exitCode: 130, stdout: 'You no longer watch it, but it goes on. To stop it: npm run cli -- job stop PROJECT\n', stderr: '' });
  assert.equal((await latestJob()).state, 'queued');
});

test('work can be stopped, and is then over', { timeout: 60_000 }, async () => {
  await run(['plan', projectId, '--stand-in']);
  assert.equal((await run(['stop', projectId])).stdout, 'Stopped.\n');
  assert.equal((await run(['stop', projectId])).stdout, 'It was stopped already.\n');
  const resumed = await run(['resume', projectId]);
  assert.deepEqual([resumed.exitCode, resumed.stderr], [1, 'This work has ended, so it cannot go on. Nothing was started.\n']);
  assert.match((await run(['follow', projectId])).stdout, /^It was stopped\.\n/);
});

test('a project without work, and one that does not exist, are named', { timeout: 60_000 }, async () => {
  for (const id of [projectId, randomUUID(), 'no-id']) {
    assert.deepEqual(await run(['status', id]), { exitCode: 1, stdout: '', stderr: 'There is no saved project with this id, or no work was ever started for it.\n' });
  }
  assert.equal((await run(['plan', 'no-id'])).exitCode, 1);
});

test('a new plan is refused while a failed one holds paid answers', { timeout: 60_000 }, async () => {
  await run(['plan', projectId, '--confirm-cost', await priceCode()]);
  refusedStage = 'outline';
  await workUntil('failed');
  for (const argv of [['plan', projectId], ['plan', projectId, '--stand-in']]) {
    const { exitCode, stderr } = await run(argv);
    assert.equal(exitCode, 1);
    assert.match(stderr, /^An earlier plan is not finished, .*\nGoing on sends 1 request again.*\nTo agree and go on: .*\nTo give up, also what was already answered: .* job stop PROJECT\n$/);
  }
  await run(['stop', projectId]);
  await priceCode();
});

test('a plan that a person has edited gets no price and no job', { timeout: 60_000 }, async () => {
  const opened = await openProject(sample.services, LOCAL_PRINCIPAL, { projectId });
  assert.ok(opened.status === 'opened');
  const edited = prepareVersion({ deckJson: await readInputDeck('charts'), planJson: { ...(reference.video_plan as object), revision: 1 }, files: [] });
  assert.ok(edited.status === 'ready');
  await saveVersion(sample.services, LOCAL_PRINCIPAL, { projectId, expectedVersionId: opened.project.version.versionId, prepared: edited.prepared });
  assert.deepEqual(await run(['plan', projectId]), {
    exitCode: 1, stdout: '', stderr: 'This plan holds changes that a person made, and a new plan would replace them. Nothing was sent.\n',
  });
});

test('a job whose worker has died asks for another one', { timeout: 60_000 }, async () => {
  await run(['plan', projectId, '--stand-in']);
  const job = await claimNextJob(testDatabase.database, [PRACTICE_PLAN_JOB], 60_000);
  assert.ok(job !== null);
  await letLeaseRunOut(testDatabase.database, job.jobId);
  assert.match((await run(['status', projectId])).stdout, /^Plan \(free practice run\): begun, but its worker has gone silent\.\nA worker has to be running\./);
  assert.match((await run(['stop', projectId])).stdout, /^Nothing new is sent\. Its worker has gone silent/);
  assert.match((await run(['resume', projectId])).stderr, /^It is being stopped, so it cannot go on\.\n/);
});

test('when the answer to a start is lost, that is said', { timeout: 60_000 }, async () => {
  const wrapDatabase = (database: Database) => losingAnswers({ ...sample.services, database }).database;
  const { exitCode, stderr } = await begin(['plan', projectId, '--stand-in'], { wrapDatabase }).ended;
  assert.equal(exitCode, 1);
  assert.match(stderr, /\nIt is not known whether the work was started\. Look before you do anything else: npm run cli -- job status PROJECT\n$/);
  assert.equal((await latestJob()).state, 'queued');
});

test('a worker does not start while decks would also go to LangSmith', async () => {
  const { exitCode, stderr } = await begin(['work'], { env: { LANGSMITH_TRACING: 'true' } }).ended;
  assert.deepEqual([exitCode, stderr], [1, 'LANGSMITH_TRACING is set, which would send the text of every deck to LangSmith. Unset it and start the worker again.\n']);
});
