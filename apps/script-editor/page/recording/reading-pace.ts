// How far the words of the teleprompter have come. Pure arithmetic: every time is the browser's
// performance.now(), and a position is a number of words, so 2.5 is the middle of the third word.
//
// The pace is even on purpose, also at the end of a sentence: the person decides where to breathe.
export const SLOWEST_PACE = 60;
export const FASTEST_PACE = 260;
export const PACE_STEP = 5;

// Where a word stands in its text.
export interface WordPlace {
  start: number;
  end: number;
}

// Counts as the plan and the text box do: a word is what stands between white space.
export function wordsOf(text: string): WordPlace[] {
  return [...text.matchAll(/\S+/g)].map((match) => ({ start: match.index, end: match.index + match[0].length }));
}

// The nearest pace, in words a minute, that the teleprompter offers.
export function fittingPace(wordsPerMinute: number): number {
  const rounded = Math.round(wordsPerMinute / PACE_STEP) * PACE_STEP;
  return Math.min(Math.max(rounded, SLOWEST_PACE), FASTEST_PACE);
}

export interface ReadingPace {
  // Starts, or goes on after a pause.
  run(now: number): void;
  pause(now: number): void;
  setWordsPerMinute(wordsPerMinute: number, now: number): void;
  jumpTo(position: number, now: number): void;
  position(now: number): number;
  isAtEnd(now: number): boolean;
  // Without the pauses.
  spokenMs(now: number): number;
}

export function makeReadingPace(wordCount: number, firstWordsPerMinute: number): ReadingPace {
  let wordsPerMinute = firstWordsPerMinute;
  let isRunning = false;
  // What was true at the last change. Everything later is worked out from here, so a new speed
  // counts only from the moment it was chosen.
  let changedAt = 0;
  let positionThen = 0;
  let spokenMsThen = 0;

  function runningMs(now: number): number {
    return isRunning ? Math.max(0, now - changedAt) : 0;
  }

  function position(now: number): number {
    const wordsSinceThen = (runningMs(now) / 60_000) * wordsPerMinute;
    return Math.min(positionThen + wordsSinceThen, wordCount);
  }

  function spokenMs(now: number): number {
    return spokenMsThen + runningMs(now);
  }

  // Must come before every change.
  function settle(now: number): void {
    const settledPosition = position(now);
    const settledMs = spokenMs(now);
    positionThen = settledPosition;
    spokenMsThen = settledMs;
    changedAt = now;
  }

  return {
    run: (now) => {
      settle(now);
      isRunning = true;
    },
    pause: (now) => {
      settle(now);
      isRunning = false;
    },
    setWordsPerMinute: (newPace, now) => {
      settle(now);
      wordsPerMinute = newPace;
    },
    jumpTo: (newPosition, now) => {
      settle(now);
      positionThen = Math.min(Math.max(newPosition, 0), wordCount);
    },
    position,
    isAtEnd: (now) => position(now) >= wordCount,
    spokenMs,
  };
}

export function secondsText(seconds: number): string {
  return `${seconds.toFixed(1)} s`;
}

// `isSaved`: whether the words that were spoken are the ones the plan's length was made for.
export function resultSentence(spokenMs: number, plannedSeconds: number | null, isSaved: boolean): string {
  const taken = `You took ${secondsText(spokenMs / 1000)}.`;
  if (plannedSeconds === null) {
    return `${taken} The plan has no usable length for this scene.`;
  }
  const whichWords = isSaved ? 'these words' : 'the saved words, not for these';
  return `${taken} The plan allows ${secondsText(plannedSeconds)} for ${whichWords}.`;
}
