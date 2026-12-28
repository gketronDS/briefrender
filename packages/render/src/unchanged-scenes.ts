// Which scenes look exactly the same in two videos. Compared are the render manifests, which
// decide every frame, and not what a command meant to change.
import { isDeepStrictEqual } from 'node:util';
import type { ManifestScene, RenderManifest } from '../../contracts/src/render-manifest.ts';

// The scene as a viewer sees it. Where it starts in the video does not count: a longer scene
// before it moves it, but shows no other picture.
function look(manifest: RenderManifest, scene: ManifestScene) {
  const { first_frame: firstFrame, audio: _notSeen, ...shown } = scene;
  const cues = manifest.captions.cues.filter((cue) => cue.scene_id === scene.id);
  const captions = cues.map((cue) => ({ start: cue.start_frame - firstFrame, end: cue.end_frame - firstFrame, lines: cue.lines }));
  return { shown, captions };
}

export function unchangedSceneIds(before: RenderManifest, after: RenderManifest): string[] {
  const scenesBefore = new Map(before.scenes.map((scene) => [scene.id, scene]));
  const unchanged = after.scenes.filter((scene) => {
    const sceneBefore = scenesBefore.get(scene.id);
    return sceneBefore !== undefined && isDeepStrictEqual(look(before, sceneBefore), look(after, scene));
  });
  return unchanged.map((scene) => scene.id);
}
