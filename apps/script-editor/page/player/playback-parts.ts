// What playback.ts needs of the browser, and what it offers to the section on the page. Types only.
import type { RenderManifest } from '../../../../packages/contracts/src/render-manifest.ts';
import type { PlayerVideo } from '../../script-types.ts';

export interface Sound<Clip> {
  // Lets the clock run. Browsers allow it only after a press of the person.
  wake(): void;
  // Stops the clock.
  rest(): void;
  // The sound's clock in seconds, and the part of it that has reached the person's ears.
  time(): number;
  heardTime(): number;
  start(clip: Clip, at: number, part: { offset: number; duration: number }): void;
  // Ends every sound that was started, also one that has not begun.
  stopAll(): void;
}

// One scene, ready to be shown and heard.
export interface SceneMedia<Slide, Clip> {
  slide: Slide;
  clip: Clip | null;
  // Why the scene has a clip that cannot be heard here.
  soundProblem: string | null;
}

export interface PlaybackParts<Slide, Clip> {
  sound: Sound<Clip>;
  loadScene(video: PlayerVideo, sceneIndex: number, signal: AbortSignal): Promise<SceneMedia<Slide, Clip>>;
  drawFrame(manifest: RenderManifest, frame: number, slide: Slide): void;
  clearFrame(): void;
  // Called whenever `state` may have changed.
  onChange(): void;
}

export interface PlaybackState {
  video: PlayerVideo | null;
  frame: number;
  // Whether the person wants it to play. It may still be loading.
  isPlaying: boolean;
  isLoading: boolean;
  // Why the present scene cannot be shown.
  problem: string | null;
  soundProblem: string | null;
}

export interface Playback {
  state(): PlaybackState;
  play(): void;
  pause(): void;
  seek(frame: number): void;
  // Called for every picture of the screen, and now and then while the page is hidden.
  tick(): void;
  // Null when there is no video that can be shown. The place is kept for the next one.
  setVideo(video: PlayerVideo | null): void;
}
