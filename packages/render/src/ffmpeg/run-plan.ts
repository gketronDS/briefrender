// The typed description of one FFmpeg run (D17). The lowering (lower.ts) fills it from the
// manifest; the builder (filter-graph.ts) turns it into arguments and a filter graph. Nothing
// here knows the manifest, and nothing here is a free-form FFmpeg string.
import type { Viewport } from '../../../contracts/src/render-manifest.ts';
import type { PixelBox } from '../frame-pixels.ts';
import type { AudioPlan } from './audio-steps.ts';

export type OutputSizeName = '1080p' | '720p';

export const OUTPUT_SIZES: Readonly<Record<OutputSizeName, { width: number; height: number }>> = {
  '1080p': { width: 1920, height: 1080 },
  '720p': { width: 1280, height: 720 },
};

export interface EncoderSettings {
  encoder: string;
  preset: string;
  crf: number;
  tune: string;
  pixelFormat: 'yuv420p';
}

// Chosen by measurement on a 2-core machine (see the pull request): the filters, not the
// encoder, take most of the time, so a slower preset buys nothing; crf 20 keeps slide text
// crisp when zoomed; `stillimage` suits pictures that do not change between frames.
// It is kept for a video with a moving face: there it gave the same file size as `film` or no
// tune, and a difference too small to see (SSIM 0.978 against 0.980).
export const DEFAULT_ENCODER_SETTINGS: EncoderSettings = {
  encoder: 'libx264',
  preset: 'veryfast',
  crf: 20,
  tune: 'stillimage',
  pixelFormat: 'yuv420p',
};

// Every filter the graph uses; the export checks the installed FFmpeg has them all first.
export const REQUIRED_FILTERS: readonly string[] = [
  'scale',
  'pad',
  'setsar',
  'format',
  'setparams',
  'perspective',
  'loop',
  'settb',
  'setpts',
  'fps',
  'trim',
  'concat',
  'drawbox',
  'drawtext',
  'color',
  'overlay',
];

// The four corners of the source region a camera window shows, in canvas pixels:
// 0 top-left, 1 top-right, 2 bottom-left, 3 bottom-right.
export interface Corners {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  x3: number;
  y3: number;
}

// A still camera segment is drawn once and repeated; a moving one is computed per frame.
export type CameraStep = { kind: 'still'; frames: number; corners: Corners } | { kind: 'move'; frames: number; from: Viewport; to: Viewport };

// A slide drawn by FFmpeg itself, in whole pixels. Colours are FFmpeg's '0xRRGGBB'. The boxes
// are drawn first, then the texts, the pictures and the logo.
export interface DrawingSteps {
  backgroundColor: string;
  boxes: { x: number; y: number; width: number; height: number; color: string }[];
  texts: {
    // The name of the file in the run's text folder that holds the line.
    textFile: string;
    // The name of a file in packages/render/fonts.
    fontFile: string;
    fontSizePx: number;
    align: 'left' | 'center';
    // The line's left edge, or its middle when it is centred.
    x: number;
    baselineY: number;
    color: string;
  }[];
  pictures: PictureStep[];
  logo: PictureStep | null;
}

// `input` is the picture's place in picturePaths.
export interface PictureStep {
  input: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

// What a scene shows: a picture (its place in picturePaths) or a drawing.
export type SceneSource = { kind: 'picture'; input: number } | { kind: 'drawing'; drawing: DrawingSteps };

// The speaker's face over a scene: `source` is cut from the camera picture (in its pixels) and
// scaled to `target` on the canvas. After `pictures` pictures the last one is held.
export interface PresenterStep {
  // Its number among all of FFmpeg's inputs.
  input: number;
  pictures: number;
  source: PixelBox;
  target: PixelBox;
}

// One scene: where its picture is scaled to on the canvas (whole pixels), then its camera steps.
// A drawing always fills the canvas.
export interface SceneSteps {
  source: SceneSource;
  fit: { x: number; y: number; width: number; height: number };
  steps: CameraStep[];
  // Left out for a scene that does not show its speaker.
  presenter?: PresenterStep;
}

// Something drawn on top of the joined video. Frames are of the whole video, inclusive;
// null means every frame. Colours are FFmpeg's '0xRRGGBB'.
export type Overlay =
  | { kind: 'band'; x: number; y: number; width: number; height: number; color: string; opacity: number; firstFrame: number | null; lastFrame: number | null }
  | {
      kind: 'text';
      // The name of the file in the run's text folder that holds the line.
      textFile: string;
      fontSizePx: number;
      anchor: 'center' | 'right';
      anchorX: number;
      baselineY: number;
      color: string;
      opacity: number;
      firstFrame: number | null;
      lastFrame: number | null;
    };

export interface FfmpegRunPlan {
  width: number;
  height: number;
  fps: 30;
  totalFrames: number;
  // '0x1a1a2e'
  canvasColor: string;
  // Job-relative, in the order of FFmpeg's inputs: one for each scene with a picture, then the
  // pictures that drawings use (placed ones and logos). After all of them come the audio's clips, and
  // after those the presenters' files.
  picturePaths: string[];
  scenes: SceneSteps[];
  // In drawing order.
  overlays: Overlay[];
  // One per drawn line. A text never contains a line break (it would start a new line).
  textFiles: { name: string; text: string }[];
  encoder: EncoderSettings;
  // Left out for a video with no audio track.
  audio?: AudioPlan;
  // Job-relative, one for each scene with a presenter. Left out when there is none.
  presenterPaths?: string[];
}
