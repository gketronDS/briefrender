// Notices when the browser does not start the sound after Play. The picture follows the clock of
// the sound, so it would stand still for ever. Only the start is watched: a clock that has once
// moved is trusted, or a computer that wakes from sleep would look like one without sound.

// Shorter waits are usual and are not mentioned.
const LATE_AFTER_SECONDS = 1;
const FAILED_AFTER_SECONDS = 4;

// 'fine' also when nothing was started. 'failed' stays until the next `begin`.
export type SoundStart = 'fine' | 'late' | 'failed';

export function makeSoundStartWatch(soundTime: () => number, wallTime: () => number) {
  // The two clocks at the moment of Play, while the sound has not moved since.
  let begun: { soundTime: number; wallTime: number } | null = null;
  let result: SoundStart = 'fine';

  function findResult(start: { soundTime: number; wallTime: number }): SoundStart {
    if (soundTime() > start.soundTime) {
      return 'fine';
    }
    const waitedSeconds = wallTime() - start.wallTime;
    if (waitedSeconds >= FAILED_AFTER_SECONDS) {
      return 'failed';
    }
    return waitedSeconds >= LATE_AFTER_SECONDS ? 'late' : 'fine';
  }

  return {
    result: () => result,
    begin: () => {
      begun = { soundTime: soundTime(), wallTime: wallTime() };
      result = 'fine';
    },
    fail: () => {
      begun = null;
      result = 'failed';
    },
    // Playing has ended, so nothing is waited for.
    end: () => {
      begun = null;
      result = result === 'failed' ? 'failed' : 'fine';
    },
    // Looks at the clocks. Gives whether `result` has changed.
    check: (): boolean => {
      if (begun === null) {
        return false;
      }
      const before = result;
      result = findResult(begun);
      if (result === 'failed' || soundTime() > begun.soundTime) {
        begun = null;
      }
      return result !== before;
    },
  };
}
