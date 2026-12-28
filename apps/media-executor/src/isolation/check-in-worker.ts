// Checks a container's answer in a thread with its own limits. A small answer can be made so
// that checking it takes gigabytes of memory or a very long time. In this process that would end
// or freeze everything else; a thread that passes its limits is ended alone.
import { Worker } from 'node:worker_threads';
import type { CheckTask } from './check-answer-worker.ts';
import type { CheckedAnswer, OriginalFile } from './checked-read-result.ts';

const CHECK_MEMORY_MB = 1024;
const CHECK_TIMEOUT_MS = 60_000;

export type CheckOutcome = CheckedAnswer | { status: 'invalid' } | { status: 'interrupted' };

export function checkInWorker(answer: Uint8Array, original: OriginalFile, signal?: AbortSignal): Promise<CheckOutcome> {
  if (signal?.aborted === true) {
    return Promise.resolve({ status: 'interrupted' });
  }
  const task: CheckTask = { answer, original };
  const worker = new Worker(new URL('./check-answer-worker.ts', import.meta.url), {
    workerData: task,
    env: {},
    resourceLimits: { maxOldGenerationSizeMb: CHECK_MEMORY_MB },
  });
  return new Promise((resolve) => {
    const settle = (outcome: CheckOutcome): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', interrupt);
      void worker.terminate();
      resolve(outcome);
    };
    const timer = setTimeout(() => settle({ status: 'invalid' }), CHECK_TIMEOUT_MS);
    const interrupt = (): void => settle({ status: 'interrupted' });
    signal?.addEventListener('abort', interrupt);
    worker.on('message', (checked: CheckedAnswer | null) => settle(checked ?? { status: 'invalid' }));
    // Out of memory arrives here too.
    worker.on('error', () => settle({ status: 'invalid' }));
    worker.on('exit', () => settle({ status: 'invalid' }));
  });
}
