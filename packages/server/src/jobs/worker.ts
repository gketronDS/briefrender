// Does the jobs in the queue, one at a time. Any number of these may run, on one computer or on
// many; the database decides who does what.
import { setTimeout as sleep } from 'node:timers/promises';
import { ConnectionLostError } from '../db/database.ts';
import type { Database } from '../db/database.ts';
import { claimNextJob, renewClaim, saveProgress } from './claim-job.ts';
import type { ClaimState } from './claim-job.ts';
import { endJob } from './end-job.ts';
import type { JobEnding } from './end-job.ts';
import type { ClaimedJob, JobClaim, JobProblem, JobProgress } from './job-types.ts';
import { callRecordOf } from './model-calls.ts';
import type { CallRecord } from './model-calls.ts';

export interface JobTools {
  // Aborted when the work has to stop: the person cancelled it, the worker is being shut down, or
  // the job may belong to another worker by now. Start nothing new after that, wait for what is
  // under way, and then throw.
  signal: AbortSignal;
  // Shows the page how far the work is.
  report(progress: JobProgress): void;
  // Every paid request has to go through this.
  calls: CallRecord;
}

// Does one kind of job and gives its result as plain JSON. It may be run again from the start
// after another worker stopped halfway, so doing it twice has to do no harm.
export type JobHandler = (job: ClaimedJob, tools: JobTools) => Promise<unknown>;

// Thrown by a handler to end its job with sentences for the person. Any other error is a mistake
// in the program, and the person only reads that it went wrong.
export class JobFailure extends Error {
  readonly problem: JobProblem;

  constructor(code: string, messages: string[]) {
    super(messages.join(' '));
    this.name = 'JobFailure';
    this.problem = { code, messages };
  }
}

export interface WorkerOptions {
  database: Database;
  handlers: Readonly<Record<string, JobHandler>>;
  // Aborted to shut the worker down.
  stop: AbortSignal;
  // For whoever runs the worker. Never holds a customer's words.
  log(line: string): void;
  // How long a silent worker keeps its job.
  leaseMs?: number;
  // How long to wait when there is nothing to do.
  pollMs?: number;
}

const LEASE_MS = 60_000;
const POLL_MS = 1_000;
// A worker tries this often to renew its lease before the lease runs out.
const RENEWALS_PER_LEASE = 4;
const UNEXPECTED: JobProblem = { code: 'unexpected', messages: ['Something went wrong while this was being done. What was already answered is kept.'] };

// Returns when `stop` is aborted and the job at hand has been put back.
export async function runWorker(options: WorkerOptions): Promise<void> {
  const { stop, log, pollMs = POLL_MS } = options;
  while (!stop.aborted) {
    let didSomething = false;
    try {
      didSomething = await runNextJob(options);
    } catch (error) {
      if (!isConnectionLoss(error)) {
        throw error;
      }
      log('The database cannot be reached. Trying again.');
    }
    if (!didSomething) {
      await sleep(pollMs, undefined, { signal: stop }).catch(() => {}); // Only `stop` can end it early.
    }
  }
}

// Gives false when there was nothing to do.
export async function runNextJob(options: WorkerOptions): Promise<boolean> {
  const { database, handlers, stop, log, leaseMs = LEASE_MS } = options;
  const job = await claimNextJob(database, Object.keys(handlers), leaseMs);
  if (job === null) {
    return false;
  }
  log(`Job ${job.jobId} (${job.kind}), attempt ${job.attempt}: started.`);
  const lease = keepLease(database, job, leaseMs);
  try {
    const signal = AbortSignal.any([stop, lease.lost]);
    const ending = await doJob(options, job, signal);
    // Without an ending the lease is left to run out, and then the job is taken again.
    const state = ending === null ? null : await endJob(database, job, ending);
    log(`Job ${job.jobId}: ${state ?? 'left to another worker'}.`);
  } finally {
    await lease.release();
  }
  return true;
}

async function doJob({ database, handlers, stop, log }: WorkerOptions, job: ClaimedJob, signal: AbortSignal): Promise<JobEnding | null> {
  const progress = reportInOrder(database, job);
  try {
    const result = await handlers[job.kind](job, { signal, report: progress.report, calls: callRecordOf(database, job) });
    return { kind: 'succeeded', result };
  } catch (error) {
    if (isConnectionLoss(error)) {
      log(`Job ${job.jobId}: the database could not be reached.`);
      return null;
    }
    if (stop.aborted) {
      return { kind: 'released' };
    }
    if (error instanceof JobFailure) {
      return { kind: 'failed', problem: error.problem };
    }
    // Only the kind of error: its message may repeat what is in the customer's files.
    if (!signal.aborted) {
      log(`Job ${job.jobId}: unexpected ${error instanceof Error ? error.name : typeof error}.\n${placesIn(error)}`);
    }
    return { kind: 'failed', problem: UNEXPECTED };
  } finally {
    await progress.finished();
  }
}

// The lines of a stack that name files of the program, without the message above them.
function placesIn(error: unknown): string {
  const lines = error instanceof Error ? (error.stack ?? '').split('\n') : [];
  return lines.filter((line) => /^\s+at .*:\d+:\d+\)?$/.test(line)).join('\n');
}

// Renews the lease until it is released. `lost` is aborted when the work should stop.
function keepLease(database: Database, claim: JobClaim, leaseMs: number): { lost: AbortSignal; release(): Promise<void> } {
  const lost = new AbortController();
  const released = new AbortController();
  const renewing = (async () => {
    // A clock that only goes forward. Counted from before each request, so that this worker
    // always gives up earlier than the database does.
    let safeUntil = performance.now() + leaseMs;
    while (!released.signal.aborted) {
      await sleep(leaseMs / RENEWALS_PER_LEASE, undefined, { signal: released.signal }).catch(() => {});
      if (released.signal.aborted) {
        return;
      }
      const askedAt = performance.now();
      const state = await tryToRenew(database, claim, leaseMs);
      if (state === 'held') {
        safeUntil = askedAt + leaseMs;
      } else if (state !== null || performance.now() >= safeUntil) {
        lost.abort();
      }
    }
  })();
  return {
    lost: lost.signal,
    release: () => {
      released.abort();
      return renewing;
    },
  };
}

// Null when the database gave no answer.
async function tryToRenew(database: Database, claim: JobClaim, leaseMs: number): Promise<ClaimState | null> {
  try {
    return await renewClaim(database, claim, leaseMs);
  } catch {
    return null;
  }
}

// Saves one report after the other, so that an older one never replaces a newer one. A report
// that cannot be saved is left out: the work is worth more than the page's last step.
function reportInOrder(database: Database, claim: JobClaim): { report(progress: JobProgress): void; finished(): Promise<void> } {
  let last: Promise<unknown> = Promise.resolve();
  return {
    report: (progress) => {
      last = last.then(() => saveProgress(database, claim, progress)).catch(() => {});
    },
    finished: async () => {
      await last;
    },
  };
}

// The planner puts an error of its own around the first one.
function isConnectionLoss(error: unknown): boolean {
  let current = error;
  while (current instanceof Error) {
    if (current instanceof ConnectionLostError) {
      return true;
    }
    current = current.cause;
  }
  return false;
}
