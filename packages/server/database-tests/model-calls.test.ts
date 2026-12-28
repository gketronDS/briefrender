// The record that keeps a job from paying twice for one AI request.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { ConnectionLostError, StatementRefusedError } from '../src/db/database.ts';
import type { Database } from '../src/db/database.ts';
import { endJob } from '../src/jobs/end-job.ts';
import type { JobView } from '../src/jobs/job-types.ts';
import { openCall, settleCall } from '../src/jobs/model-calls.ts';
import { readJob } from '../src/jobs/read-job.ts';
import { cancelJob, resumeJob } from '../src/jobs/request-job.ts';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import { callToOpen, claimSampleJob, letLeaseRunOut, refusalOf, startSampleJob, viewOf } from '../src/testing/sample-jobs.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const FAILED = { kind: 'failed', problem: { code: 'broken', messages: ['It broke.'] } } as const;

let testDatabase: TestDatabase;
let database: Database;
let jobId: string;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  ({ database } = testDatabase);
});
after(() => testDatabase.drop());
beforeEach(async () => {
  await database.write((sql) => sql.query("UPDATE jobs SET state = 'cancelled', lease_until = NULL, problem = NULL, ended_at = now()"));
  jobId = (await startSampleJob(database)).id; // At most 1 dollar and 4 requests.
});

async function read(): Promise<JobView> {
  const job = await readJob(database, LOCAL_PRINCIPAL, jobId);
  assert.ok(job !== null);
  return job;
}

test('an answer is kept for the next worker, with what it cost', async () => {
  const silent = await claimSampleJob(database);
  const call = callToOpen('outline');
  assert.deepEqual(await openCall(database, silent, call), { kind: 'send' });
  assert.deepEqual((await read()).cost, { requestsSent: 1, knownUsd: 0, atMostUsd: 0.3 });
  await settleCall(database, silent, call.callId, { kind: 'answered', costUsd: 0.05, answer: { value: 'a\0b' } });
  await letLeaseRunOut(database, jobId);
  const next = await claimSampleJob(database);
  assert.deepEqual(await openCall(database, next, callToOpen('outline')), { kind: 'answered', answer: { value: 'a\0b' } });
  assert.deepEqual((await read()).cost, { requestsSent: 1, knownUsd: 0.05, atMostUsd: 0.05 });
});

test('a request that a dead worker left without an answer is not sent again until a person agrees', async () => {
  const call = callToOpen('outline');
  await openCall(database, await claimSampleJob(database), call);
  await letLeaseRunOut(database, jobId);
  const next = await claimSampleJob(database);
  assert.deepEqual(await openCall(database, next, callToOpen('outline')), { kind: 'uncertain' });
  assert.equal(await endJob(database, next, FAILED), 'needs_input');
  const asking = await read();
  assert.deepEqual([asking.problem?.code, asking.resend], ['answer_missing', { attempt: 2, requests: 1, atMostUsd: 0.3 }]);

  for (const wrong of [{ requests: 0 }, { atMostUsd: 0.2 }, { attempt: 1 }]) {
    assert.equal(refusalOf(await resumeJob(database, LOCAL_PRINCIPAL, jobId, { ...asking.resend, ...wrong })), 'resend_price_changed');
  }
  const resumed = viewOf(await resumeJob(database, LOCAL_PRINCIPAL, jobId, asking.resend));
  assert.deepEqual([resumed.state, resumed.budget], ['queued', { maxCostUsd: 1.3, maxRequests: 5 }]);
  // Pressed twice: agreed to once.
  assert.deepEqual(viewOf(await resumeJob(database, LOCAL_PRINCIPAL, jobId, asking.resend)).budget, resumed.budget);
  assert.deepEqual(await openCall(database, await claimSampleJob(database), callToOpen('outline')), { kind: 'send' });
});

test('one yes pays for one more try, also when it arrives again after the same failure', async () => {
  const failOnce = async (): Promise<void> => {
    const job = await claimSampleJob(database);
    const call = callToOpen('outline');
    assert.equal((await openCall(database, job, call)).kind, 'send');
    await settleCall(database, job, call.callId, { kind: 'failed', costUsd: null, answer: { code: 'provider_error' } });
    await endJob(database, job, FAILED);
  };
  await failOnce();
  const { resend } = await read();
  viewOf(await resumeJob(database, LOCAL_PRINCIPAL, jobId, resend));
  await failOnce();
  assert.equal(refusalOf(await resumeJob(database, LOCAL_PRINCIPAL, jobId, resend)), 'resend_price_changed');
  assert.deepEqual((await read()).budget, { maxCostUsd: 1.3, maxRequests: 5 });
});

test('an answer is kept although the database cannot take it at first', async () => {
  const job = await claimSampleJob(database);
  const call = callToOpen('outline');
  await openCall(database, job, call);
  const errors = [new StatementRefusedError('55P03', null, null), new ConnectionLostError('down', true), new StatementRefusedError('57014', null, null)];
  const troubled: Database = {
    ...database,
    write: (work) => {
      const error = errors.shift();
      return error === undefined ? database.write(work) : Promise.reject(error);
    },
  };
  await settleCall(troubled, job, call.callId, { kind: 'answered', costUsd: 0.1, answer: 'kept' }, [0, 1, 1, 1]);
  assert.deepEqual(await openCall(database, job, callToOpen('outline')), { kind: 'answered', answer: 'kept' });
});

test('an answer that comes after the job was lost is still kept', async () => {
  const slow = await claimSampleJob(database);
  const call = callToOpen('outline');
  await openCall(database, slow, call);
  await letLeaseRunOut(database, jobId);
  const next = await claimSampleJob(database);
  await openCall(database, next, callToOpen('outline'));
  await endJob(database, next, FAILED);
  const { resend } = await read();
  await resumeJob(database, LOCAL_PRINCIPAL, jobId, resend);
  await settleCall(database, slow, call.callId, { kind: 'answered', costUsd: 0.1, answer: 'late' });
  assert.deepEqual(await openCall(database, await claimSampleJob(database), callToOpen('outline')), { kind: 'answered', answer: 'late' });
});

test('the same call opened again after a lost reply is still one request', async () => {
  const job = await claimSampleJob(database);
  const call = callToOpen('outline');
  assert.deepEqual(await openCall(database, job, call), { kind: 'send' });
  assert.deepEqual(await openCall(database, job, call), { kind: 'send' });
  assert.equal((await read()).cost.requestsSent, 1);
});

test('requests at the same moment cannot go past the approved cost together', async () => {
  const job = await claimSampleJob(database);
  const opened = await Promise.all(['a', 'b', 'c', 'd'].map((name) => openCall(database, job, callToOpen(name))));
  assert.deepEqual(opened.map(({ kind }) => kind).toSorted(), ['over_budget', 'send', 'send', 'send']);
});

test('the approved number of requests holds over all attempts', async () => {
  for (const name of ['a', 'b', 'c', 'd']) {
    const job = await claimSampleJob(database);
    const call = callToOpen(name, { ceilingUsd: 0.01 });
    assert.equal((await openCall(database, job, call)).kind, 'send');
    await settleCall(database, job, call.callId, { kind: 'answered', costUsd: 0, answer: name });
    await endJob(database, job, { kind: 'released' });
  }
  const job = await claimSampleJob(database);
  assert.deepEqual(await openCall(database, job, callToOpen('e', { ceilingUsd: 0.01 })), { kind: 'over_budget', maxCostUsd: 1, maxRequests: 4 });
});

test('a limit that is used up to the last cent is not passed by rounding', async () => {
  const job = await claimSampleJob(database);
  for (const [name, ceilingUsd] of [['a', 0.1], ['b', 0.2], ['c', 0.7]] as const) {
    assert.equal((await openCall(database, job, callToOpen(name, { ceilingUsd }))).kind, 'send');
  }
  assert.equal((await openCall(database, job, callToOpen('d', { ceilingUsd: 0.000001 }))).kind, 'over_budget');
});

test('a request that never left is forgotten', async () => {
  const job = await claimSampleJob(database);
  const call = callToOpen('outline');
  await openCall(database, job, call);
  await settleCall(database, job, call.callId, { kind: 'not_sent' });
  assert.equal((await read()).cost.requestsSent, 0);
  assert.equal((await openCall(database, job, callToOpen('outline'))).kind, 'send');
});

test('a failure is given again instead of sent again, until a person agrees', async () => {
  const job = await claimSampleJob(database);
  const call = callToOpen('outline');
  await openCall(database, job, call);
  await settleCall(database, job, call.callId, { kind: 'failed', costUsd: 0.02, answer: { code: 'refused' } });
  assert.deepEqual(await openCall(database, job, callToOpen('outline')), { kind: 'failed', answer: { code: 'refused' } });
  assert.equal(await endJob(database, job, FAILED), 'failed');
  const failed = await read();
  assert.deepEqual([failed.cost.knownUsd, failed.resend], [0.02, { attempt: 1, requests: 1, atMostUsd: 0.3 }]);
  await resumeJob(database, LOCAL_PRINCIPAL, jobId, failed.resend);
  assert.equal((await openCall(database, await claimSampleJob(database), callToOpen('outline'))).kind, 'send');
});

test('a request without an answer waits for a person, whatever error came out in the end', async () => {
  const job = await claimSampleJob(database);
  const call = callToOpen('outline');
  await openCall(database, job, call);
  await settleCall(database, job, call.callId, { kind: 'unknown' });
  assert.equal(await endJob(database, job, FAILED), 'needs_input');
  assert.equal((await read()).cost.atMostUsd, 0.3);
});

test('nothing is sent for a job that was cancelled or taken by another worker', async () => {
  const silent = await claimSampleJob(database);
  await letLeaseRunOut(database, jobId);
  const next = await claimSampleJob(database);
  assert.deepEqual(await openCall(database, silent, callToOpen('a')), { kind: 'stopped' });
  await cancelJob(database, LOCAL_PRINCIPAL, jobId);
  assert.deepEqual(await openCall(database, next, callToOpen('a')), { kind: 'stopped' });
});

test('replies are taken away when the job has ended, also one that comes later', async () => {
  const job = await claimSampleJob(database);
  const [early, late] = [callToOpen('early'), callToOpen('late')];
  await openCall(database, job, early);
  await openCall(database, job, late);
  await settleCall(database, job, early.callId, { kind: 'answered', costUsd: 0.1, answer: 'words' });
  await cancelJob(database, LOCAL_PRINCIPAL, jobId);
  await endJob(database, job, FAILED);
  await settleCall(database, job, late.callId, { kind: 'answered', costUsd: 0.1, answer: 'words' });
  const rows = await database.readSnapshot((sql) => sql.query('SELECT state, answer::text AS answer FROM job_model_calls WHERE job_id = $1', [jobId]));
  assert.deepEqual(rows, [{ state: 'answered', answer: null }, { state: 'answered', answer: null }]);
  assert.deepEqual((await read()).cost, { requestsSent: 2, knownUsd: 0.2, atMostUsd: 0.2 });
});

test('a call of a job that is gone is settled without an error', async () => {
  await settleCall(database, { principal: LOCAL_PRINCIPAL, jobId: randomUUID(), attempt: 1 }, randomUUID(), { kind: 'answered', costUsd: 0, answer: 1 });
});
