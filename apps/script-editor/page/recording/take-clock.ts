// How long a take has lasted, how long it may last, and whether any sound arrives. Pure arithmetic:
// every time is the browser's performance.now().

// In milliseconds. The server takes from 0.3 to 120 seconds, and what a browser records differs a
// little from what the clock here has counted. `shortestMs` counts from the first movement of the
// words, the others from the beginning of the recording. `tailMs` is how long the recording goes on
// after the end of a take: a person presses "Done" with the last syllable, and a wireless microphone
// is a little late.
export const TAKE_LIMITS = { shortestMs: 500, longestMs: 118_000, warnFromMs: 100_000, tailMs: 250 };

export type TakeLimits = typeof TAKE_LIMITS;

export interface TakeClock {
  run(now: number): void;
  pause(now: number): void;
  // Without the pauses.
  ms(now: number): number;
}

export function makeTakeClock(): TakeClock {
  let msBefore = 0;
  let runsSince: number | null = null;
  const ms = (now: number) => msBefore + (runsSince === null ? 0 : now - runsSince);
  return {
    run: (now) => {
      msBefore = ms(now);
      runsSince = now;
    },
    pause: (now) => {
      msBefore = ms(now);
      runsSince = null;
    },
    ms,
  };
}

// Null while there is time enough. The tail counts as if it were recorded already.
export function secondsLeft(recordedMs: number, limits: Pick<TakeLimits, 'longestMs' | 'warnFromMs' | 'tailMs'>): number | null {
  const wholeMs = recordedMs + limits.tailMs;
  return wholeMs < limits.warnFromMs ? null : Math.max(0, Math.ceil((limits.longestMs - wholeMs) / 1000));
}

// Of the highest point of the sound wave, from 0 to 1. A quiet room stays below it.
export const QUIETEST_VOICE = 0.01;

// Gives a function that is told each level, and says whether there was no sound for `patienceMs`.
export function makeSilenceWatch(patienceMs: number): (level: number, now: number) => boolean {
  let heardAt: number | null = null;
  return (level, now) => {
    if (heardAt === null || level >= QUIETEST_VOICE) {
      heardAt = now;
    }
    return now - heardAt >= patienceMs;
  };
}
