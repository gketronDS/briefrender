import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sampleRenderManifest } from '../../contracts/src/testing/sample-render-manifest.ts';
import { unchangedSceneIds } from './unchanged-scenes.ts';

test('two equal videos have only unchanged scenes', () => {
  assert.deepEqual(unchangedSceneIds(sampleRenderManifest(), sampleRenderManifest()), ['scn_01', 'scn_02']);
});

test('a scene that only starts later is unchanged', () => {
  const after = sampleRenderManifest();
  const [first, second] = after.scenes;
  assert.ok(first !== undefined && second !== undefined);
  first.frame_count = 90;
  second.first_frame = 90;
  assert.deepEqual(unchangedSceneIds(sampleRenderManifest(), after), ['scn_02']);
});

test('another picture, camera move, length or caption is a change', () => {
  const changes: ((manifest: ReturnType<typeof sampleRenderManifest>) => void)[] = [
    (manifest) => Object.assign(manifest.scenes[0]?.picture ?? {}, { sha256: 'c'.repeat(64) }),
    (manifest) => Object.assign(manifest.scenes[0]?.camera.segments[1]?.to ?? {}, { zoom: 1.5 }),
    (manifest) => Object.assign(manifest.scenes[0] ?? {}, { frame_count: 61 }),
    (manifest) => Object.assign(manifest.captions.cues[0]?.lines[0] ?? {}, { text: 'Revenue: 90% up' }),
    (manifest) => Object.assign(manifest.captions.cues[1] ?? {}, { end_frame: 59 }),
  ];
  for (const change of changes) {
    const after = sampleRenderManifest();
    change(after);
    assert.deepEqual(unchangedSceneIds(sampleRenderManifest(), after), ['scn_02'], change.toString());
  }
});

test('a scene that was not there before is not unchanged', () => {
  const before = sampleRenderManifest();
  before.scenes.pop();
  assert.deepEqual(unchangedSceneIds(before, sampleRenderManifest()), ['scn_01']);
});
