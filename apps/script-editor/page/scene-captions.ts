// The part "Captions" of the inspector: the lines that the player shows during the selected scene.
import type { RenderManifest } from '../../../packages/contracts/src/render-manifest.ts';
import { FPS } from '../../../packages/render/src/frame-time.ts';
import { findElement, makeElement } from './make-element.ts';
import { preciseClockText } from './scene-times.ts';

export interface SceneCaption {
  // From when to when, in the whole video.
  time: string;
  lines: string[];
}

export function captionsOf(manifest: Pick<RenderManifest, 'captions'>, sceneId: string): SceneCaption[] {
  const cues = manifest.captions.cues.filter((cue) => cue.scene_id === sceneId);
  return cues.map((cue) => ({
    time: `${preciseClockText(cue.start_frame / FPS)} – ${preciseClockText(cue.end_frame / FPS)}`,
    lines: cue.lines.map((line) => line.text),
  }));
}

function makeCaption(caption: SceneCaption): HTMLElement {
  const item = makeElement('li');
  item.append(makeElement('span', 'quiet', caption.time), ...caption.lines.map((line) => makeElement('p', '', line)));
  return item;
}

export function showSceneCaptions(manifest: RenderManifest | null, sceneId: string): void {
  const captions = manifest === null ? [] : captionsOf(manifest, sceneId);
  findElement('caption-list', HTMLElement).replaceChildren(...captions.map(makeCaption));
  const none = findElement('no-captions', HTMLElement);
  none.hidden = captions.length > 0;
  none.textContent = manifest === null ? 'There is no video to show now, so there are no captions either.' : 'This scene has no captions.';
}
