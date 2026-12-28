// Starting, taking, ending, cancelling and resuming a job.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import type { Database } from '../src/db/database.ts';
import { MAX_TAKEOVERS, claimNextJob, renewClaim, saveProgress } from '../src/jobs/claim-job.ts';
import { endJob } from '../src/jobs/end-job.ts';
import { readJob, readLatestJob } from '../src/jobs/read-job.ts';
import { cancelJob, resumeJob, startJob } from '../src/jobs/request-job.ts';
import type { JobRequest } from '../src/jobs/request-job.ts';
import type { JobResult, JobView } from '../src/jobs/job-types.ts';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import type { Principal } from '../src/ports.ts';
import { claimSampleJob, jobRequest, letLeaseRunOut, refusalOf, startSampleJob, viewOf } from '../src/testing/sample-jobs.ts';
import { countRows, insertProject } from '../src/testing/saved-rows.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const FAILED = { kind: 'failed', problem: { code: 'broken', messages: ['It broke.'] } } as const;
const STRANGER: Principal = { workspaceId: '00000000-0000-4000-8000-000000000002', actor: 'local' };

let testDatabase: TestDatabase;
let database: Database;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  ({ database } = testDatabase);
});
after(() => testDatabase.drop());
beforeEach(() => database.write(async (sql) => {
  await sql.query('DELETE FROM job_model_calls');
  await sql.query('DELETE FROM jobs');
}));

function start(request: JobRequest): Promise<JobResult> {
  return startJob(database, { newId: randomUUID }, LOCAL_PRINCIPAL, request);
}

// Agrees to what the page shows now.
async function resume(jobId: string): Promise<JobResult> {
  return resumeJob(database, LOCAL_PRINCIPAL, jobId, (await read(jobId)).resend);
}

async function read(jobId: string): Promise<JobView> {
  const job = await readJob(database, LOCAL_PRINCIPAL, jobId);
  assert.ok(job !== null);
  return job;
}

test('a job goes from the queue to a result that a page can read later', async () => {
  const projectId = await insertProject(database);
  const started = await startSampleJob(database, { projectId });
  assert.deepEqual([started.state, started.projectId, started.budget], ['queued', projectId, { maxCostUsd: 1, maxRequests: 4 }]);
  const job = await claimSampleJob(database);
  assert.deepEqual([job.jobId, job.attempt, job.input, job.principal], [started.id, 1, { size: 3 }, LOCAL_PRINCIPAL]);
  const progress = { steps: [{ label: 'Read', state: 'running' as const }], detail: 'Page 2' };
  assert.equal(await saveProgress(database, job, progress), 'held');
  const running = await readLatestJob(database, LOCAL_PRINCIPAL, projectId);
  assert.deepEqual([running?.state, running?.progress], ['running', progress]);
  assert.equal(await endJob(database, job, { kind: 'succeeded', result: { version: 2 } }), 'succeeded');
  const ended = await read(job.jobId);
  assert.deepEqual([ended.state, ended.result, ended.problem], ['succeeded', { version: 2 }, null]);
  assert.ok(ended.endedAt !== null);
  assert.equal(await claimNextJob(database, ['test'], 1_000), null);
});

test('the same request is one job, also when it arrives twice at once', async () => {
  const request = jobRequest({ projectId: await insertProject(database) });
  const [first, second] = await Promise.all([start(request), start(request)]);
  assert.equal(viewOf(first).id, viewOf(second).id);
  await claimSampleJob(database);
  assert.equal(viewOf(await start(request)).state, 'running');
  assert.deepEqual(await countRows(database, ['jobs']), { jobs: 1 });
});

test('equal requests at the same moment never hear that something else is being done', async () => {
  for (let round = 0; round < 40; round += 1) {
    const request = jobRequest({ projectId: await insertProject(database) });
    const results = await Promise.all(Array.from({ length: 8 }, () => start(request)));
    assert.equal(new Set(results.map((result) => viewOf(result).id)).size, 1);
  }
});

test('a request id cannot be used for other work', async () => {
  const request = jobRequest();
  await start(request);
  for (const changes of [{ input: { size: 4 } }, { kind: 'other' }, { budget: { maxCostUsd: 2, maxRequests: 4 } }]) {
    assert.equal(refusalOf(await start({ ...request, ...changes })), 'request_reused');
  }
  for (const requestId of ['', 'x'.repeat(201), 'a\0b']) {
    assert.equal(refusalOf(await start(jobRequest({ requestId }))), 'invalid_request_id');
  }
});

test('a project has one unfinished job', async () => {
  const projectId = await insertProject(database);
  const first = await startSampleJob(database, { projectId });
  assert.equal(refusalOf(await start(jobRequest({ projectId }))), 'project_has_job');
  await cancelJob(database, LOCAL_PRINCIPAL, first.id);
  const second = await startSampleJob(database, { projectId });
  assert.equal((await readLatestJob(database, LOCAL_PRINCIPAL, projectId))?.id, second.id);
});

test('a project of another workspace, or none, is refused alike', async () => {
  for (const projectId of [randomUUID(), 'not an id']) {
    assert.equal(refusalOf(await start(jobRequest({ projectId }))), 'project_not_found');
  }
  const { id } = await startSampleJob(database);
  assert.equal(await readJob(database, STRANGER, id), null);
  assert.equal(await readJob(database, LOCAL_PRINCIPAL, 'not an id'), null);
  assert.equal(refusalOf(await cancelJob(database, STRANGER, id)), 'job_not_found');
  assert.equal(refusalOf(await resumeJob(database, STRANGER, id, { attempt: 0, requests: 0, atMostUsd: 0 })), 'job_not_found');
});

test('workers that look at the same moment get different jobs, oldest first', async () => {
  const jobs = [];
  for (let count = 0; count < 5; count += 1) {
    jobs.push((await startSampleJob(database)).id);
  }
  const first = await claimSampleJob(database);
  assert.equal(first.jobId, jobs[0]);
  const others = await Promise.all(Array.from({ length: 6 }, () => claimNextJob(database, ['test'], 60_000)));
  const taken = others.flatMap((job) => (job === null ? [] : [job.jobId]));
  assert.deepEqual(taken.toSorted(), jobs.slice(1).toSorted());
});

test('a worker takes only the kinds it knows', async () => {
  await startSampleJob(database, { kind: 'other' });
  assert.equal(await claimNextJob(database, ['test'], 1_000), null);
});

test('a silent worker loses its job, and nothing it says afterwards counts', async () => {
  const { id } = await startSampleJob(database);
  const silent = await claimSampleJob(database);
  assert.equal(await claimNextJob(database, ['test'], 60_000), null);
  await letLeaseRunOut(database, id);
  const next = await claimSampleJob(database);
  assert.deepEqual([next.jobId, next.attempt], [id, 2]);
  assert.equal(await renewClaim(database, silent, 60_000), 'lost');
  assert.equal(await saveProgress(database, silent, { steps: [], detail: 'late' }), 'lost');
  assert.equal(await endJob(database, silent, { kind: 'succeeded', result: 'late' }), null);
  assert.deepEqual([(await read(id)).state, (await read(id)).progress], ['running', null]);
  assert.equal(await endJob(database, next, { kind: 'succeeded', result: 'good' }), 'succeeded');
  assert.equal((await read(id)).result, 'good');
});

test('a renewed lease keeps the job', async () => {
  const { id } = await startSampleJob(database);
  const job = await claimSampleJob(database);
  await letLeaseRunOut(database, id);
  assert.equal(await renewClaim(database, job, 60_000), 'held');
  assert.equal(await claimNextJob(database, ['test'], 60_000), null);
});

test('ending a job twice, after a lost reply, changes nothing', async () => {
  const { id } = await startSampleJob(database);
  const job = await claimSampleJob(database);
  await endJob(database, job, { kind: 'succeeded', result: 1 });
  assert.equal(await endJob(database, job, { kind: 'succeeded', result: 2 }), 'succeeded');
  assert.equal((await read(id)).result, 1);
});

test('a job that keeps ending its workers is given up, until a person starts it again', async () => {
  const { id } = await startSampleJob(database);
  for (let count = 0; count < MAX_TAKEOVERS; count += 1) {
    await claimSampleJob(database);
    assert.equal((await read(id)).isAbandoned, false);
    await letLeaseRunOut(database, id);
    assert.equal((await read(id)).isAbandoned, true);
  }
  assert.equal(await claimNextJob(database, ['test'], 60_000), null);
  const givenUp = await read(id);
  assert.deepEqual([givenUp.state, givenUp.problem?.code], ['failed', 'worker_stopped']);
  assert.equal(viewOf(await resume(id)).state, 'queued');
  assert.equal((await claimSampleJob(database)).jobId, id);
});

test('a worker that is shut down puts its job back, which counts as no failure', async () => {
  const { id } = await startSampleJob(database);
  for (let count = 0; count < MAX_TAKEOVERS + 1; count += 1) {
    assert.equal(await endJob(database, await claimSampleJob(database), { kind: 'released' }), 'queued');
  }
  assert.equal((await read(id)).state, 'queued');
});

test('cancelling a job that waits ends it at once', async () => {
  const { id } = await startSampleJob(database);
  assert.equal(viewOf(await cancelJob(database, LOCAL_PRINCIPAL, id)).state, 'cancelled');
  assert.equal(await claimNextJob(database, ['test'], 60_000), null);
  assert.equal(viewOf(await cancelJob(database, LOCAL_PRINCIPAL, id)).state, 'cancelled');
  assert.equal(refusalOf(await resume(id)), 'cannot_resume');
});

test('cancelling a job that runs tells its worker', async () => {
  for (const ending of [FAILED, { kind: 'released' }] as const) {
    const { id } = await startSampleJob(database);
    const job = await claimSampleJob(database);
    const view = viewOf(await cancelJob(database, LOCAL_PRINCIPAL, id));
    assert.deepEqual([view.state, view.isStopping], ['running', true]);
    assert.equal(await renewClaim(database, job, 60_000), 'cancelled');
    assert.equal(await endJob(database, job, ending), 'cancelled');
    assert.equal((await read(id)).isStopping, false);
  }
});

test('a cancelled job whose worker died is ended by the next worker that looks', async () => {
  const { id } = await startSampleJob(database);
  await claimSampleJob(database);
  await cancelJob(database, LOCAL_PRINCIPAL, id);
  await letLeaseRunOut(database, id);
  const other = await startSampleJob(database);
  assert.equal((await claimSampleJob(database)).jobId, other.id);
  assert.equal((await read(id)).state, 'cancelled');
});

test('work that was finished before it was cancelled is kept', async () => {
  const { id } = await startSampleJob(database);
  const job = await claimSampleJob(database);
  await cancelJob(database, LOCAL_PRINCIPAL, id);
  assert.equal(await endJob(database, job, { kind: 'succeeded', result: 1 }), 'succeeded');
});

test('a failed job can go on, unless the project has other work by now', async () => {
  const projectId = await insertProject(database);
  const { id } = await startSampleJob(database, { projectId });
  await endJob(database, await claimSampleJob(database), FAILED);
  assert.deepEqual((await read(id)).problem, FAILED.problem);
  const other = await startSampleJob(database, { projectId });
  assert.equal(refusalOf(await resume(id)), 'project_has_job');
  await cancelJob(database, LOCAL_PRINCIPAL, other.id);
  const resumed = viewOf(await resume(id));
  assert.deepEqual([resumed.state, resumed.problem], ['queued', null]);
  assert.equal(viewOf(await resume(id)).state, 'queued');
});

test('a job that is gone with its project stops its worker', async () => {
  const { id } = await startSampleJob(database);
  const job = await claimSampleJob(database);
  await database.write((sql) => sql.query('DELETE FROM jobs WHERE id = $1', [id]));
  assert.equal(await renewClaim(database, job, 60_000), 'lost');
  assert.equal(await endJob(database, job, { kind: 'succeeded', result: 1 }), null);
});
