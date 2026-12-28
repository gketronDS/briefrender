// Does the jobs in the queue, one at a time. Any number of these may run, on one computer or on
// many; the database decides who does what.
import { setTimeout as sleep } from 'node:timers/promises';
import { ConnectionLostError, StatementRefusedError } from '../db/database.ts';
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
  // While the database is away for hours, the same line every second would bury all others.
  let trouble: string | null = null;
  const sayRecovered = (): void => {
    if (trouble !== null) {
      trouble = null;
      log('The database answers again.');
    }
  };
  // The first line about a job means that the database gave it, so that is said before.
  const logAfterRecovery = (line: string): void => {
    sayRecovered();
    log(line);
  };
  while (!stop.aborted) {
    let didSomething = false;
    try {
      didSomething = await runNextJob({ ...options, log: logAfterRecovery });
      sayRecovered();
    } catch (error) {
      // Neither message holds a value from a row. Any other error is a mistake in this program.
      if (!(error instanceof ConnectionLostError || error instanceof StatementRefusedError)) {
        throw error;
      }
      if (error.message !== trouble) {
        log(`${error.message} Trying again until it works.`);
        trouble = error.message;
      }
    }
    if (!didSomething) {
      await sleep(pollMs, undefined, { signal: stop }).catch(() => {}); // Only `stop` can end it early.
    }
  }
}

// Gives false when there was nothing to do.
export async function runNextJob(options: WorkerOptions): Promise<boolean> {
  const { database, handlers, stop, log, leaseMs = LEASE_MS } = options;
  const askedAt = performance.now();
  const job = await claimNextJob(database, Object.keys(handlers), leaseMs);
  if (job === null) {
    return false;
  }
  log(`Job ${job.jobId} (${job.kind}), attempt ${job.attempt}: started.`);
  const lease = keepLease(database, job, leaseMs, askedAt);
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

async function doJob({ database, handlers, log }: WorkerOptions, job: ClaimedJob, signal: AbortSignal): Promise<JobEnding | null> {
  const progress = reportInOrder(database, job);
  try {
    const result = await handlers[job.kind](job, { signal, report: progress.report, calls: callRecordOf(database, job) });
    // Here, so that a result that cannot be written as JSON fails this job and not the worker.
    return { kind: 'succeeded', result: JSON.parse(JSON.stringify(result ?? null)) };
  } catch (error) {
    if (isConnectionLoss(error)) {
      log(`Job ${job.jobId}: the database could not be reached.`);
      return null;
    }
    // Not a failure: the job goes back to the queue. endJob makes it 'cancelled' when that was the
    // reason, and does nothing when another worker has the job.
    if (signal.aborted) {
      return { kind: 'released' };
    }
    if (error instanceof JobFailure) {
      return { kind: 'failed', problem: error.problem };
    }
    // Only the kind of error: its message may repeat what is in the customer's files.
    log(`Job ${job.jobId}: unexpected ${error instanceof Error ? error.name : typeof error}.\n${placesIn(error)}`);
    return { kind: 'failed', problem: UNEXPECTED };
  } finally {
    await progress.finished();
  }
}

// The lines of a stack that name files of the program, without the message above them.
function placesIn(error: unknown): string {
  if (!(error instanceof Error) || error.stack === undefined) {
    return '';
  }
  const messageStart = error.stack.indexOf(error.message);
  if (messageStart === -1) {
    return ''; // The message was changed later, so it cannot be told from the rest.
  }
  const lines = error.stack.slice(messageStart + error.message.length).split('\n');
  return lines.filter((line) => /^\s+at .*:\d+:\d+\)?$/.test(line)).join('\n');
}

// Renews the lease until it is released. `lost` is aborted when the work should stop. `askedAt` is
// when the lease was asked for.
function keepLease(database: Database, claim: JobClaim, leaseMs: number, askedAt: number): { lost: AbortSignal; release(): Promise<void> } {
  const lost = new AbortController();
  const released = new AbortController();
  // Counted from before each request, on a clock that only goes forward, so that this worker gives
  // up before the database does. A timer, because a request to a database that hangs takes long.
  let giveUp: NodeJS.Timeout;
  const countFrom = (requestedAt: number): void => {
    clearTimeout(giveUp);
    giveUp = setTimeout(() => lost.abort(), requestedAt + leaseMs - performance.now());
  };
  countFrom(askedAt);
  const renewing = (async () => {
    for (;;) {
      await sleep(leaseMs / RENEWALS_PER_LEASE, undefined, { signal: released.signal }).catch(() => {});
      if (released.signal.aborted) {
        return;
      }
      const requestedAt = performance.now();
      const state = await tryToRenew(database, claim, leaseMs);
      if (state === 'held' && !released.signal.aborted) {
        countFrom(requestedAt);
      } else if (state === 'lost' || state === 'cancelled') {
        lost.abort();
      }
    }
  })();
  return {
    lost: lost.signal,
    release: () => {
      released.abort();
      clearTimeout(giveUp);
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
