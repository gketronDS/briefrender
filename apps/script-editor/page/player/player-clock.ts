// The player's arithmetic, without anything of the browser. The sound's clock decides which frame
// is shown: nobody hears a dropped picture, but everybody hears sound that stops or jumps.
import type { ManifestScene, RenderManifest } from '../../../../packages/contracts/src/render-manifest.ts';
import { presenterView } from '../../../../packages/render/src/frame-at.ts';
import { FPS } from '../../../../packages/render/src/frame-time.ts';

export interface RunningClock {
  startFrame: number;
  // When startFrame begins, in seconds of the sound's clock.
  startedAt: number;
}

export function frameAtTime(clock: RunningClock, time: number): number {
  const elapsed = Math.max(time - clock.startedAt, 0);
  return Math.floor(clock.startFrame + elapsed * FPS);
}

export function timeOfFrame(clock: RunningClock, frame: number): number {
  return clock.startedAt + (frame - clock.startFrame) / FPS;
}

// Where the sound is, in seconds from the start of this frame. Below 0 when it is still to come.
export function secondsSinceFrame(clock: RunningClock, frame: number, time: number): number {
  return time - timeOfFrame(clock, frame);
}

// Which camera picture belongs to a frame of the video. Before the scene it is the first one.
export function cameraPictureAt(scene: Pick<ManifestScene, 'first_frame' | 'presenter'>, frame: number): number {
  const sceneFrame = Math.max(frame - scene.first_frame, 0);
  return scene.presenter === undefined ? 0 : presenterView(scene.presenter, sceneFrame, FPS).pictureIndex;
}

// Scenes are back to back, so the last one that has begun holds the frame.
export function sceneIndexAt(manifest: RenderManifest, frame: number): number {
  return manifest.scenes.findLastIndex((scene) => scene.first_frame <= frame);
}

// What is left of a scene's clip from this frame on, in seconds. Null when nothing is.
export function clipPartFrom(scene: Pick<ManifestScene, 'first_frame' | 'audio'>, frame: number): { offset: number; duration: number } | null {
  if (scene.audio === undefined) {
    return null;
  }
  const offset = (frame - scene.first_frame) / FPS;
  const duration = scene.audio.duration_ms / 1000 - offset;
  return duration > 0 ? { offset, duration } : null;
}

// Where someone is in a video, in a way that still means something when the video changes.
export interface Place {
  sceneId: string;
  sceneFrame: number;
  frame: number;
}

export function placeOf(manifest: RenderManifest, frame: number): Place {
  const scene = manifest.scenes[sceneIndexAt(manifest, frame)];
  return { sceneId: scene?.id ?? '', sceneFrame: frame - (scene?.first_frame ?? 0), frame };
}

export function frameOfPlace(manifest: RenderManifest, place: Place): number {
  const scene = manifest.scenes.find((candidate) => candidate.id === place.sceneId);
  if (scene === undefined) {
    return Math.min(place.frame, manifest.total_frames - 1);
  }
  return scene.first_frame + Math.min(place.sceneFrame, scene.frame_count - 1);
}

export function lengthInSeconds(manifest: RenderManifest): number {
  return Math.round(manifest.total_frames / FPS);
}

// The whole second that a frame belongs to. The last frame is at the full length.
export function secondsAt(manifest: RenderManifest, frame: number): number {
  const isLastFrame = frame === manifest.total_frames - 1;
  return isLastFrame ? lengthInSeconds(manifest) : Math.floor(frame / FPS);
}

function timeText(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

// 'Scene 2 of 7, 0:12 of 1:03'.
export function placeText(manifest: RenderManifest, frame: number): string {
  const scene = `Scene ${sceneIndexAt(manifest, frame) + 1} of ${manifest.scenes.length}`;
  return `${scene}, ${timeText(secondsAt(manifest, frame))} of ${timeText(lengthInSeconds(manifest))}`;
}
