// The caption lines of one scene, with their times in the video.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Cue, RenderManifest } from '../../packages/contracts/src/render-manifest.ts';
import { captionsOf } from './page/scene-captions.ts';

test('a scene has its own captions, with the lines and the times of the video', () => {
  const cue = (index: number, scene_id: string, start_frame: number, end_frame: number, texts: string[]): Cue => ({ index, scene_id, start_frame, end_frame, lines: texts.map((text) => ({ text, width_em: 1 })) });
  const cues = [cue(1, 'a', 0, 45, ['One']), cue(2, 'b', 60, 123, ['Two', 'and more']), cue(3, 'b', 123, 1_830, ['Three'])];
  const manifest = { captions: { cues } } as unknown as RenderManifest;
  assert.deepEqual(captionsOf(manifest, 'b'), [
    { time: '00:02.0 – 00:04.1', lines: ['Two', 'and more'] },
    { time: '00:04.1 – 01:01.0', lines: ['Three'] },
  ]);
  assert.deepEqual(captionsOf(manifest, 'c'), []);
});
