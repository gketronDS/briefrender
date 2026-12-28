// The lowering: manifest -> the typed run plan for one FFmpeg run, at one output size.
// Geometry comes from frame-at.ts (captions, watermark) and the manifest's fractions, whole pixels
// from frame-pixels.ts; this file only turns them and the camera into steps. It decides nothing.
import { printableLine } from '../../../contracts/src/printable-text.ts';
import type { CameraSegment, RenderManifest, Viewport } from '../../../contracts/src/render-manifest.ts';
import { captionLayout, watermarkLayout } from '../frame-at.ts';
import { captionPixels, pictureFit, watermarkPixels } from '../frame-pixels.ts';
import type { PixelSize } from '../frame-pixels.ts';
import { lowerAudio } from './audio-steps.ts';
import { ffmpegColor, lowerDrawing } from './drawing-steps.ts';
import type { TextFile } from './drawing-steps.ts';
import { addPresenters, presenterPaths } from './presenter-steps.ts';
import { DEFAULT_ENCODER_SETTINGS } from './run-plan.ts';
import type { CameraStep, Corners, EncoderSettings, FfmpegRunPlan, Overlay, SceneSource, SceneSteps } from './run-plan.ts';

// The source corners of a camera window, for FFmpeg's `perspective` filter in canvas pixels.
// `perspective` maps pixel corners, not pixel centres, so each corner moves by
// -(1 - 1/zoom) / 2 px; without that the measured edge error was 1.26 px (mean -0.29 px),
// with it 0.25 px. The term and its sign were measured on FFmpeg 6.1.1.
export function stillCorners(viewport: Viewport, width: number, height: number): Corners {
  const halfPixelShift = (1 - 1 / viewport.zoom) / 2;
  const left = viewport.x * width - halfPixelShift;
  const top = viewport.y * height - halfPixelShift;
  const right = left + width / viewport.zoom;
  const bottom = top + height / viewport.zoom;
  return { x0: left, y0: top, x1: right, y1: top, x2: left, y2: bottom, x3: right, y3: bottom };
}

function sameViewport(a: Viewport, b: Viewport): boolean {
  return a.zoom === b.zoom && a.x === b.x && a.y === b.y;
}

function cameraStep(segment: CameraSegment, size: PixelSize): CameraStep {
  const frames = segment.scene_end_frame - segment.scene_start_frame;
  if (sameViewport(segment.from, segment.to)) {
    return { kind: 'still', frames, corners: stillCorners(segment.from, size.width, size.height) };
  }
  return { kind: 'move', frames, from: { ...segment.from }, to: { ...segment.to } };
}

export interface InputPicture {
  path: string;
  sha256: string;
  // For messages: which scene shows it, or that it is the logo.
  place: string;
  // For messages: the command that makes the file again.
  madeBy: 'decompose' | 'brief';
}

// The pictures FFmpeg reads, in the order of its inputs: each picture scene's own, then each
// picture that a drawing uses (placed on it, or its logo) once, however many scenes show it.
export function inputPictures(manifest: RenderManifest): InputPicture[] {
  const pictures: InputPicture[] = [];
  const drawnOn = new Map<string, InputPicture>();
  const addOnce = (picture: InputPicture): void => {
    if (!drawnOn.has(picture.path)) {
      drawnOn.set(picture.path, picture);
    }
  };
  for (const scene of manifest.scenes) {
    if (scene.picture !== undefined) {
      pictures.push({ path: scene.picture.path, sha256: scene.picture.sha256, place: `scene ${printableLine(scene.id)}`, madeBy: 'decompose' });
    }
    for (const { picture } of scene.drawing?.pictures ?? []) {
      addOnce({ path: picture.path, sha256: picture.sha256, place: `scene ${printableLine(scene.id)}`, madeBy: 'brief' });
    }
    const logo = scene.drawing?.logo?.picture;
    if (logo !== undefined) {
      addOnce({ path: logo.path, sha256: logo.sha256, place: 'the logo', madeBy: 'brief' });
    }
  }
  return [...pictures, ...drawnOn.values()];
}

function lowerScenes(manifest: RenderManifest, size: PixelSize, textFiles: TextFile[]): SceneSteps[] {
  const inputPaths = inputPictures(manifest).map((picture) => picture.path);
  const drawnOnStart = manifest.scenes.filter((scene) => scene.picture !== undefined).length;
  const inputOf = (path: string): number => inputPaths.indexOf(path, drawnOnStart);
  let nextPictureInput = 0;
  return manifest.scenes.map((scene, sceneIndex) => {
    const fit = pictureFit(scene.picture_rect, size);
    const steps = scene.camera.segments.map((segment) => cameraStep(segment, size));
    let source: SceneSource;
    if (scene.drawing === undefined) {
      source = { kind: 'picture', input: nextPictureInput };
      nextPictureInput += 1;
    } else {
      source = { kind: 'drawing', drawing: lowerDrawing(scene.drawing, inputOf, sceneIndex, size, textFiles) };
    }
    return { source, fit, steps };
  });
}

function cueFileName(cueIndex: number, lineNumber: number): string {
  return `cue-${String(cueIndex).padStart(4, '0')}-${lineNumber}.txt`;
}

interface Drawn {
  overlays: Overlay[];
  textFiles: TextFile[];
}

// Per cue: its band, then one text per line, all shown on the cue's frames only.
function lowerCaptions(manifest: RenderManifest, size: PixelSize, drawn: Drawn): void {
  const style = manifest.captions.style;
  for (const cue of manifest.captions.cues) {
    const pixels = captionPixels(captionLayout(manifest, cue), size);
    const firstFrame = cue.start_frame;
    const lastFrame = cue.end_frame - 1;
    drawn.overlays.push({
      kind: 'band',
      ...pixels.band,
      color: ffmpegColor(style.band_color),
      opacity: style.band_opacity,
      firstFrame,
      lastFrame,
    });
    pixels.lines.forEach((line, lineIndex) => {
      const textFile = cueFileName(cue.index, lineIndex + 1);
      drawn.textFiles.push({ name: textFile, text: line.text });
      drawn.overlays.push({
        kind: 'text',
        textFile,
        fontSizePx: pixels.fontSizePx,
        anchor: 'center',
        anchorX: line.centerX,
        baselineY: line.baselineY,
        color: ffmpegColor(style.text_color),
        opacity: 1,
        firstFrame,
        lastFrame,
      });
    });
  }
}

// The watermark is on every frame, drawn last so it sits above the captions.
function lowerWatermark(manifest: RenderManifest, size: PixelSize, drawn: Drawn): void {
  const view = watermarkLayout(manifest);
  if (view === null) {
    return;
  }
  const pixels = watermarkPixels(view, size);
  drawn.overlays.push({
    kind: 'band',
    ...pixels.band,
    color: '0x000000',
    opacity: view.bandOpacity,
    firstFrame: null,
    lastFrame: null,
  });
  drawn.textFiles.push({ name: 'watermark.txt', text: view.text });
  drawn.overlays.push({
    kind: 'text',
    textFile: 'watermark.txt',
    fontSizePx: pixels.fontSizePx,
    anchor: 'right',
    anchorX: pixels.rightX,
    baselineY: pixels.baselineY,
    color: '0xffffff',
    opacity: view.textOpacity,
    firstFrame: null,
    lastFrame: null,
  });
}

export function lowerManifest(manifest: RenderManifest, size: PixelSize, encoder: EncoderSettings = DEFAULT_ENCODER_SETTINGS): FfmpegRunPlan {
  const drawn: Drawn = { overlays: [], textFiles: [] };
  const scenes = lowerScenes(manifest, size, drawn.textFiles);
  // Captions stay in the sidecar files only unless they are burned in.
  if (manifest.captions.burned_in) {
    lowerCaptions(manifest, size, drawn);
  }
  lowerWatermark(manifest, size, drawn);
  const audio = lowerAudio(manifest);
  const picturePaths = inputPictures(manifest).map((picture) => picture.path);
  const facePaths = presenterPaths(manifest);
  const firstPresenterInput = picturePaths.length + (audio?.clips.length ?? 0);
  return {
    width: size.width,
    height: size.height,
    fps: 30,
    totalFrames: manifest.total_frames,
    canvasColor: ffmpegColor(manifest.canvas_color),
    picturePaths,
    scenes: addPresenters(scenes, manifest, size, firstPresenterInput),
    overlays: drawn.overlays,
    textFiles: drawn.textFiles,
    encoder: { ...encoder },
    ...(audio === null ? {} : { audio }),
    ...(facePaths.length === 0 ? {} : { presenterPaths: facePaths }),
  };
}
