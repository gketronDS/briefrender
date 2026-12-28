// `job follow`: prints each step of a job as it is done, until the job ends or needs the person.
import { setTimeout as sleep } from 'node:timers/promises';
import type { JobView } from '../../../packages/server/src/jobs/job-types.ts';
import { isGoingOn, workerAdvice } from './job-lines.ts';

export interface FollowOptions {
  // Null when there is no such job any more.
  read(): Promise<JobView | null>;
  say(line: string): void;
  // Ends the watching, and not the job.
  stop: AbortSignal;
  pollMs?: number;
  // How long a job may wait before the person is told that it needs a worker.
  patienceMs?: number;
}

// `last` is the job as it was seen last, if it was seen at all.
export type FollowEnd = { how: 'ended'; last: JobView } | { how: 'gone' } | { how: 'interrupted'; last: JobView | null };

export async function followJob({ read, say, stop, pollMs = 1_000, patienceMs = 5_000 }: FollowOptions): Promise<FollowEnd> {
  const said = new Set<string>();
  const sayOnce = (line: string): void => {
    if (!said.has(line)) {
      said.add(line);
      say(line);
    }
  };
  const stopped = new Promise<'stopped'>((resolve) => { stop.addEventListener('abort', () => resolve('stopped')); });
  let last: JobView | null = null;
  let waitingSince = performance.now();
  while (!stop.aborted) {
    // A database that hangs must not keep the person waiting after Ctrl-C.
    const job: JobView | null | 'stopped' = await Promise.race([read(), stopped]);
    if (job === 'stopped') {
      break;
    }
    if (job === null) {
      return { how: 'gone' };
    }
    last = job;
    for (const { label, state } of job.progress?.steps ?? []) {
      if (state === 'done') sayOnce(`Done: ${label}`);
    }
    if (!isGoingOn(job)) {
      return { how: 'ended', last };
    }
    const hasWorker = job.state === 'running' && !job.isAbandoned;
    if (hasWorker) {
      waitingSince = performance.now();
    } else if (performance.now() - waitingSince >= patienceMs) {
      sayOnce(workerAdvice(job));
    }
    if (hasWorker && job.isStopping) {
      sayOnce('Stopping, as soon as the requests under way have their answers.');
    }
    await sleep(pollMs, undefined, { signal: stop }).catch(() => {}); // Only `stop` can end it early.
  }
  return { how: 'interrupted', last };
}
