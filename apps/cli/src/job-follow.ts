// `job follow`: prints each step of a job as it is done, until the job ends or needs the person.
import { setTimeout as sleep } from 'node:timers/promises';
import type { JobView } from '../../../packages/server/src/jobs/job-types.ts';
import { WORKER_ADVICE } from './job-lines.ts';

export interface FollowOptions {
  read(): Promise<JobView | null>;
  say(line: string): void;
  // Ends the watching, and not the job.
  stop: AbortSignal;
  pollMs?: number;
  // How long a job may wait before the person is told that it needs a worker.
  patienceMs?: number;
}

// The job as it was seen last. Null when there is no such job any more.
export async function followJob({ read, say, stop, pollMs = 1_000, patienceMs = 5_000 }: FollowOptions): Promise<JobView | null> {
  const said = new Set<string>();
  const sayOnce = (line: string): void => {
    if (!said.has(line)) {
      said.add(line);
      say(line);
    }
  };
  let waitingSince = performance.now();
  for (;;) {
    const job = await read();
    if (job === null || (job.state !== 'queued' && job.state !== 'running')) {
      return job;
    }
    if (job.state === 'running') {
      waitingSince = performance.now();
    } else if (performance.now() - waitingSince >= patienceMs) {
      sayOnce(WORKER_ADVICE);
    }
    for (const { label, state } of job.progress?.steps ?? []) {
      if (state === 'done') sayOnce(`Done: ${label}`);
    }
    if (job.isStopping) {
      sayOnce('Stopping, as soon as the requests under way have their answers.');
    }
    if (stop.aborted) {
      return job;
    }
    await sleep(pollMs, undefined, { signal: stop }).catch(() => {}); // Only `stop` can end it early.
  }
}
