// The same "random" numbers every time for the same seed, so that a result can be checked by
// running it again. (The mulberry32 generator. Never use it for passwords or keys.)
export type Random = () => number;

export function repeatableRandom(seed: number): Random {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

// A number from a bell curve around 0 with a spread of 1. (The Box-Muller method.)
export function bellCurve(random: Random): number {
  // 1 minus the number, because the logarithm of 0 does not exist.
  return Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
}
