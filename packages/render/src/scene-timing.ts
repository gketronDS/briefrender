// How long a scene lasts, and by how much its camera moves are stretched. A scene with measured
// audio lasts as long as the audio; a scene without any keeps the plan's reading-rate estimate.
import type { AudioTrack } from '../../contracts/src/render-manifest.ts';
import type { Scene } from '../../contracts/src/video-plan.ts';
import { FPS, sceneFrameCount } from './frame-time.ts';

// The reference has no tail: its next scene starts the moment the audio ends. Six frames
// (0.2 s) leave a breath between scenes.
export const AUDIO_TAIL_FRAMES = 6;

// The reference encodes AAC at 192 kb/s and sets no channel count, so its track follows its
// clips. Its silence is mono; its speech is assumed to be mono too (not checked).
export const AUDIO_TRACK: AudioTrack = {
  codec: 'aac',
  sample_rate_hz: 48_000,
  channels: 1,
  bitrate_kbps: 192,
  tail_frames: AUDIO_TAIL_FRAMES,
};

// When one word of the narration is spoken, in milliseconds from the start of the clip.
export interface SpokenWord {
  startMs: number;
  endMs: number;
}

// One scene's narration clip, measured by the caller. The path is relative to the job folder.
export interface SceneClip {
  path: string;
  sha256: string;
  // A whole number of milliseconds.
  durationMs: number;
  // One for each word of the narration, when the voice reported them; captions follow them.
  words?: readonly SpokenWord[];
}

export interface SceneTiming {
  frameCount: number;
  // What every move's start and duration are multiplied by.
  moveScale: number;
  source: 'plan_estimate' | 'measured_audio';
}

export function hasUsableDuration(scene: Scene): boolean {
  return Number.isFinite(scene.duration) && scene.duration > 0;
}

// Milliseconds are multiplied before they are divided, so 1000 ms is exactly 30 frames.
export function framesForAudio(durationMs: number): number {
  const audioFrames = Math.ceil((durationMs * FPS) / 1000);
  return audioFrames + AUDIO_TAIL_FRAMES;
}

// The reference's rule (_rescale_moves): the moves tiled the planned length, so scaling each
// start and duration by new length / planned length makes them tile the new one. With no
// planned length above zero it leaves the moves alone.
function audioMoveScale(scene: Scene, frameCount: number): number {
  return hasUsableDuration(scene) ? frameCount / FPS / scene.duration : 1;
}

// False when the plan's length or a move's times are so extreme that scaling them to the audio
// leaves the range of numbers. Without audio nothing is scaled, so there is nothing to check.
export function movesFitAudio(scene: Scene, durationMs: number): boolean {
  const moveScale = audioMoveScale(scene, framesForAudio(durationMs));
  if (!Number.isFinite(moveScale)) {
    return false;
  }
  return scene.focus_order.every((move) => {
    const start = move.start * moveScale;
    const end = start + move.duration * moveScale;
    return Number.isFinite(start) && Number.isFinite(end);
  });
}

// Null when the scene has neither audio nor a usable estimate.
export function sceneTiming(scene: Scene, clip: SceneClip | undefined): SceneTiming | null {
  const hasEstimate = hasUsableDuration(scene);
  if (clip === undefined) {
    return hasEstimate ? { frameCount: sceneFrameCount(scene.duration), moveScale: 1, source: 'plan_estimate' } : null;
  }
  const frameCount = framesForAudio(clip.durationMs);
  return { frameCount, moveScale: audioMoveScale(scene, frameCount), source: 'measured_audio' };
}
