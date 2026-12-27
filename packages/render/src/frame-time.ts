// Time in whole frames. Every rounding of seconds to frames in the render code happens here,
// with Python's `round` (half to even), so the frame numbers match the reference exactly.
import { RENDER_FPS } from '../../contracts/src/render-manifest.ts';

export const FPS = RENDER_FPS;

// Python's round(x) for a float: the nearest integer, and on an exact half the even one
// (round(2.5) is 2, round(3.5) is 4). JavaScript's Math.round always rounds halves up, so it
// cannot be used. `value - floor` is exact for doubles, so the half test is exact too.
// Non-finite values are returned unchanged (Python would raise; callers clamp them instead).
export function roundHalfToEven(value: number): number {
  if (!Number.isFinite(value)) {
    return value;
  }
  const below = Math.floor(value);
  const fraction = value - below;
  if (fraction < 0.5) {
    return below;
  }
  if (fraction > 0.5) {
    return below + 1;
  }
  const belowIsEven = below % 2 === 0;
  return belowIsEven ? below : below + 1;
}

export function secondsToFrame(seconds: number): number {
  return roundHalfToEven(seconds * FPS);
}

// A scene always has at least one frame (zoompan.py:122: max(1, round(duration * fps))).
export function sceneFrameCount(durationSeconds: number): number {
  return Math.max(1, secondsToFrame(durationSeconds));
}
