// Runs checkReadAnswer in a thread of its own, started by check-in-worker.ts.
import { parentPort, workerData } from 'node:worker_threads';
import { checkReadAnswer } from './checked-read-result.ts';
import type { CheckedAnswer, OriginalFile } from './checked-read-result.ts';

export interface CheckTask {
  answer: Uint8Array;
  original: OriginalFile;
}

const { answer, original } = workerData as CheckTask;
let checked: CheckedAnswer | null;
try {
  checked = checkReadAnswer(answer, original);
} catch {
  // The reason can hold text the container chose, and can be very long, so it stays here.
  checked = null;
}
parentPort?.postMessage(checked);
