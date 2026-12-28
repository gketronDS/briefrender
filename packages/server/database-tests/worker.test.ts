// The loop that does the jobs.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { ConnectionLostError, StatementRefusedError } from '../src/db/database.ts';
import type { Database } from '../src/db/database.ts';
import type { JobView } from '../src/jobs/job-types.ts';
import { readJob } from '../src/jobs/read-job.ts';
import { cancelJob } from '../src/jobs/request-job.ts';
import { JobFailure, runNextJob, runWorker } from '../src/jobs/worker.ts';
import type { JobHandler, WorkerOptions } from '../src/jobs/worker.ts';
import { LOCAL_PRINCIPAL } from '../src/ports.ts';
import { letLeaseRunOut, startSampleJob } from '../src/testing/sample-jobs.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const NEVER = new AbortController().signal;

let testDatabase: TestDatabase;
let database: Database;
let logged: string[];

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  ({ database } = testDatabase);
});
after(() => testDatabase.drop());
beforeEach(async () => {
  logged = [];
  await database.write((sql) => sql.query('DELETE FROM jobs'));
});

function options(handler: JobHandler, changes: Partial<WorkerOptions> = {}): WorkerOptions {
  return { database, handlers: { test: handler }, stop: NEVER, log: (line) => logged.push(line), pollMs: 10, ...changes };
}

async function read(jobId: string): Promise<JobView> {
  const job = await readJob(database, LOCAL_PRINCIPAL, jobId);
  assert.ok(job !== null);
  return job;
}

// Work that goes on until it is told to stop.
const untilStopped: JobHandler = async (_job, { signal }) => {
  const giveUp = AbortSignal.timeout(5_000);
  await sleep(10_000, undefined, { signal: AbortSignal.any([signal, giveUp]) });
};

test('a worker does the jobs in the queue and says how far it is', async () => {
  const { id } = await startSampleJob(database);
  const didWork = await runNextJob(options(async (job, { report }) => {
    report({ steps: [], detail: 'first' });
    report({ steps: [], detail: 'second' });
    return { got: job.input };
  }));
  assert.equal(didWork, true);
  const { state, result, progress } = await read(id);
  assert.deepEqual([state, result, progress?.detail], ['succeeded', { got: { size: 3 } }, 'second']);
  assert.equal(await runNextJob(options(async () => null)), false);
});

test('a failure that was foreseen has its own sentences', async () => {
  const { id } = await startSampleJob(database);
  await runNextJob(options(async () => { throw new JobFailure('too_large', ['The deck is too large.']); }));
  assert.deepEqual((await read(id)).problem, { code: 'too_large', messages: ['The deck is too large.'] });
});

test('an unforeseen error does not put its message in the log or on the page', async () => {
  const { id } = await startSampleJob(database);
  await runNextJob(options(async () => { throw new TypeError('secret slide\n    at Dr. Secret, ward 7, 12:30:15'); }));
  const { state, problem } = await read(id);
  assert.deepEqual([state, problem?.code], ['failed', 'unexpected']);
  assert.match(logged.join('\n'), /unexpected TypeError\.\n\s+at .*worker\.test\.ts/);
  assert.doesNotMatch(logged.join('\n') + JSON.stringify(problem), /secret/);
});

test('cancelling stops the work', async () => {
  const { id } = await startSampleJob(database);
  const work = runNextJob(options(async (job, tools) => {
    await cancelJob(database, LOCAL_PRINCIPAL, job.jobId);
    await untilStopped(job, tools);
  }, { leaseMs: 200 }));
  await work;
  assert.equal((await read(id)).state, 'cancelled');
});

test('a long job keeps its lease', async () => {
  const { id } = await startSampleJob(database);
  await runNextJob(options(async () => {
    await sleep(2_200);
    assert.equal(await runNextJob(options(async () => 'thief')), false);
    return 'owner';
  }, { leaseMs: 1_000 }));
  assert.equal((await read(id)).result, 'owner');
});

test('a worker that lost its job stops, and its result is thrown away', async () => {
  const { id } = await startSampleJob(database);
  await runNextJob(options(async (job, tools) => {
    await letLeaseRunOut(database, job.jobId);
    await runNextJob(options(async () => 'second worker'));
    await assert.rejects(untilStopped(job, tools), { name: 'AbortError' });
    assert.equal(tools.signal.aborted, true);
    return 'first worker';
  }, { leaseMs: 2_000 }));
  assert.equal((await read(id)).result, 'second worker');
});

test('a worker that cannot reach the database stops before another can take the job', async () => {
  await startSampleJob(database);
  let isDown = false;
  const failing: Database = {
    ...database,
    write: (work) => (isDown ? Promise.reject(new ConnectionLostError('down', false)) : database.write(work)),
  };
  let stoppedAfterMs = 0;
  await assert.rejects(runNextJob(options(async (job, tools) => {
    isDown = true;
    const startedAt = performance.now();
    await untilStopped(job, tools).catch(() => {});
    stoppedAfterMs = performance.now() - startedAt;
    throw new Error('stopped');
  }, { database: failing, leaseMs: 400 })), ConnectionLostError);
  assert.ok(stoppedAfterMs >= 250 && stoppedAfterMs < 2_000, `stopped after ${stoppedAfterMs} ms`);
});

test('a database that hangs does not keep the worker past its lease', async () => {
  await startSampleJob(database);
  let hangs = false;
  const hanging: Database = {
    ...database,
    write: async (work) => {
      if (hangs) {
        await sleep(4_000);
      }
      return database.write(work);
    },
  };
  let stoppedAfterMs = 0;
  await runNextJob(options(async (job, tools) => {
    hangs = true;
    const startedAt = performance.now();
    await untilStopped(job, tools).catch(() => {});
    stoppedAfterMs = performance.now() - startedAt;
    hangs = false;
  }, { database: hanging, leaseMs: 1_000 }));
  assert.ok(stoppedAfterMs < 2_500, `stopped after ${stoppedAfterMs} ms`);
});

test('work that stopped because the database was away goes on later instead of failing', async () => {
  const { id } = await startSampleJob(database);
  let isDown = false;
  const failing: Database = {
    ...database,
    write: (work) => (isDown ? Promise.reject(new ConnectionLostError('down', false)) : database.write(work)),
  };
  await runNextJob(options(async (job, tools) => {
    isDown = true;
    await untilStopped(job, tools).catch(() => {});
    isDown = false;
    throw new JobFailure('stopped', ['The work was stopped, so a request was not sent.']);
  }, { database: failing, leaseMs: 400 }));
  const { state, problem } = await read(id);
  assert.deepEqual([state, problem], ['queued', null]);
});

test('a result that cannot be written as JSON fails its job, not the worker', async () => {
  const { id } = await startSampleJob(database);
  await runNextJob(options(async () => 10n));
  assert.deepEqual([(await read(id)).state, (await read(id)).problem?.code], ['failed', 'unexpected']);
});

test('work that lost the database is left for another attempt', async () => {
  const { id } = await startSampleJob(database);
  const cause = new ConnectionLostError('down', false);
  await runNextJob(options(async () => { throw new Error('planning failed', { cause }); }));
  assert.equal((await read(id)).state, 'running');
  await letLeaseRunOut(database, id);
  await runNextJob(options(async (job) => job.attempt));
  assert.equal((await read(id)).result, 2);
});

test('shutting down puts the job back and ends the loop', async () => {
  const { id } = await startSampleJob(database);
  const stop = new AbortController();
  await runWorker(options(async (job, tools) => {
    stop.abort();
    await untilStopped(job, tools);
  }, { stop: stop.signal }));
  const { state, problem } = await read(id);
  assert.deepEqual([state, problem], ['queued', null]);
});

test('the loop goes on after the database was away or refused a statement', async () => {
  const { id } = await startSampleJob(database);
  const stop = new AbortController();
  const errors = [new ConnectionLostError('down', false), new ConnectionLostError('down', false), new StatementRefusedError('55P03', null, null)];
  const failing: Database = {
    ...database,
    write: (work) => {
      const error = errors.shift();
      return error === undefined ? database.write(work) : Promise.reject(error);
    },
  };
  await runWorker(options(async () => {
    stop.abort();
    return 'done';
  }, { database: failing, stop: stop.signal }));
  assert.equal((await read(id)).result, 'done');
  // One line for each new trouble, and not for each try.
  assert.equal(logged.filter((line) => line.includes('Trying again')).length, 2);
  assert.match(logged.slice(2).join('\n'), /^The database answers again\.\nJob .*: started\.\n/);
});
