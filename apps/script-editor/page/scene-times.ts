// Names and times of the scenes, as every part of the page writes them. Nothing here needs the
// browser.
import type { SceneView } from '../script-types.ts';

export function sceneName(sceneNumber: number, title: string | null): string {
  return title === null ? `Scene ${sceneNumber}` : `Scene ${sceneNumber} · ${title}`;
}

// When each scene starts, in seconds. The lengths follow the rules of the video, so these are the
// player's times too, and they are there when no video can be shown.
export function startTimes(scenes: Pick<SceneView, 'length'>[]): number[] {
  let startsAt = 0;
  return scenes.map((scene) => {
    const start = startsAt;
    startsAt += scene.length?.seconds ?? 0;
    return start;
  });
}

function twoDigits(value: number): string {
  return String(value).padStart(2, '0');
}

// '01:05' for 65.9 seconds: a second counts when it is over.
export function clockText(seconds: number): string {
  // Adding up thirtieths of a second can end a hair below the whole second.
  const wholeSeconds = Math.floor(seconds + 0.001);
  return `${twoDigits(Math.floor(wholeSeconds / 60))}:${twoDigits(wholeSeconds % 60)}`;
}

// '01:05.9', for captions, of which several can begin in one second.
export function preciseClockText(seconds: number): string {
  const tenths = Math.round(seconds * 10);
  return `${clockText(Math.floor(tenths / 10))}.${tenths % 10}`;
}
