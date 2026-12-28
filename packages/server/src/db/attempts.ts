// How often a lost connection is tried again, and how long before each attempt.
import { setTimeout as sleep } from 'node:timers/promises';

// The longest wait before each attempt. The first starts at once.
export const WAITS_BEFORE_ATTEMPTS_MS = [0, 200, 1_000];

// When the database comes back, everyone who lost it is waiting. With waits of one fixed length
// they would all return at the same moment, so each wait is somewhere between half and the whole.
export function randomizedWait(longestMs: number, random: () => number = Math.random): number {
  const half = longestMs / 2;
  return half + random() * half;
}

export async function waitBeforeAttempt(longestMs: number): Promise<void> {
  await sleep(randomizedWait(longestMs));
}
