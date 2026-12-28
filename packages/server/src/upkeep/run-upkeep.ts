// Work that nobody asks for and that has to happen again and again, such as looking whether
// stored files are still whole. It runs beside the jobs, in the same program.
import { setTimeout as sleep } from 'node:timers/promises';

export interface UpkeepTask {
  // For the log.
  name: string;
  // Does a limited amount of work, and gives how long to wait before the next step. Two workers
  // may do the same step at the same time, so that has to do no harm. `stop` is aborted when the
  // program is ending, and waits only for this step.
  step(stop: AbortSignal): Promise<{ waitMs: number }>;
}

export interface UpkeepOptions {
  stop: AbortSignal;
  log(line: string): void;
  // How long to wait after a step that went wrong.
  retryMs?: number;
}

const RETRY_MS = 5 * 60_000;

// Returns when `stop` is aborted and the steps under way have ended.
export async function runUpkeep(tasks: readonly UpkeepTask[], options: UpkeepOptions): Promise<void> {
  await Promise.all(tasks.map((task) => repeat(task, options)));
}

async function repeat(task: UpkeepTask, { stop, log, retryMs = RETRY_MS }: UpkeepOptions): Promise<void> {
  while (!stop.aborted) {
    let waitMs = retryMs;
    try {
      ({ waitMs } = await task.step(stop));
    } catch (error) {
      // Whatever it was, the jobs must go on. Only its kind is logged: the message may hold a
      // customer's words.
      log(`${task.name} went wrong (${error instanceof Error ? error.name : typeof error}). Trying again later.`);
    }
    await sleep(waitMs, undefined, { signal: stop }).catch(() => {}); // Only `stop` can end it early.
  }
}
