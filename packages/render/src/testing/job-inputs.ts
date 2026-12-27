// Helpers that turn the recorded step-2 fixtures into compiler inputs for tests.
import type { Deck } from '../../../contracts/src/deck.ts';
import type { Scene, VideoPlan } from '../../../contracts/src/video-plan.ts';
import type { PictureSize } from '../compile-manifest.ts';

// The recorded decks have no slide pictures (step 1 ran without LibreOffice). This copy gives
// every unit a 1920x1080 picture at assets/<unit id>.png, and returns the sizes a command
// would have measured.
export function withSlidePictures(deck: Deck): { deck: Deck; pictureSizes: Map<string, PictureSize> } {
  const pictureSizes = new Map<string, PictureSize>();
  const copy = structuredClone(deck);
  copy.units = copy.units.map((unit) => {
    const path = `assets/${unit.id}.png`;
    pictureSizes.set(path, { width: 1920, height: 1080 });
    const background = { sha256: 'f'.repeat(64), media_type: 'image/png', path, url: null };
    return { ...unit, background };
  });
  return { deck: copy, pictureSizes };
}

// A copy of the plan with one scene changed.
export function planWithScene(plan: VideoPlan, index: number, change: Partial<Scene>): VideoPlan {
  const copy = structuredClone(plan);
  const scene = copy.scenes[index];
  if (scene === undefined) {
    throw new Error(`the plan has no scene ${index}`);
  }
  copy.scenes[index] = { ...scene, ...change };
  return copy;
}
