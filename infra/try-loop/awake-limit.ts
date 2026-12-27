// A time limit that does not run while the computer sleeps.
//
// A plain timer can be over at the moment a Mac wakes up, before a program that slept as well
// had its time. So short ticks are counted: a sleep of any length costs one tick.

// Returns a function that takes the limit back.
export function limitAwakeTime(limitMs: number, onOver: () => void, tickMs = 1_000): () => void {
  let ticksLeft = Math.ceil(limitMs / tickMs);
  const ticking = setInterval(() => {
    ticksLeft -= 1;
    if (ticksLeft <= 0) {
      clearInterval(ticking);
      onOver();
    }
  }, tickMs);
  return () => clearInterval(ticking);
}
