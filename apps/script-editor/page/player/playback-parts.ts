// What playback.ts needs of the browser, and what it offers to the section on the page. Types only.
import type { RenderManifest } from '../../../../packages/contracts/src/render-manifest.ts';
import type { PlayerVideo } from '../../script-types.ts';
import type { SoundStart } from './sound-start.ts';

export interface Sound<Clip> {
  // Lets the clock run. Browsers allow it only after a press of the person. Throws when this browser
  // has no sound. When it merely does not start, the clock stands still.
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

// Which camera picture a scene's face should show now, and where the sound is.
export interface FaceWish {
  pictureIndex: number;
  // In seconds from the start of the scene; below 0 while the scene is still to come. Null while
  // nothing plays.
  soundAt: number | null;
}

// The speaker's face of one scene. It loads, plays and moves by itself to do as it was last told.
export interface SceneFace<Picture> {
  follow(wish: FaceWish): void;
  // The camera picture that can be drawn now, and its number. Null when there is none.
  shown(): { index: number; picture: Picture } | null;
  // Why the face cannot be shown, and whether another Play may help.
  problem(): { sentence: string; canTryAgain: boolean } | null;
}

// One scene, ready to be shown and heard.
export interface SceneMedia<Slide, Clip> {
  slide: Slide;
  clip: Clip | null;
  // Why the scene has a clip that cannot be heard here.
  soundProblem: string | null;
  // Whether that is because the clip could not be fetched, which may work the next time.
  isClipMissing: boolean;
  // Null for a scene that does not show its speaker. It draws on the same kind of picture as a slide.
  face: SceneFace<Slide> | null;
}

// What a scene begins with.
export interface SceneStart<Slide> {
  // The scene's slide when it is loaded only because something else of it is missing.
  knownSlide: Slide | null;
  // The first camera picture that is needed.
  pictureIndex: number;
  // Called when the face shows another picture or cannot be shown any more.
  onFaceChange(): void;
}

export interface PlaybackParts<Slide, Clip> {
  sound: Sound<Clip>;
  // `signal` ends when the scene is no longer needed, also after it was loaded.
  loadScene(video: PlayerVideo, sceneIndex: number, signal: AbortSignal, start: SceneStart<Slide>): Promise<SceneMedia<Slide, Clip>>;
  // `face` is the camera picture to draw, or null.
  drawFrame(manifest: RenderManifest, frame: number, slide: Slide, face: Slide | null): void;
  clearFrame(): void;
  // Seconds that go on whatever the sound does.
  wallTime(): number;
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
  faceProblem: string | null;
  soundStart: SoundStart;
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
