// The lowering: manifest -> the typed run plan for one FFmpeg run, at one output size.
// Geometry comes from frame-at.ts (captions, watermark) and the manifest's fractions; this
// file only turns fractions into pixels and the camera into steps. It decides nothing.
import { printableLine } from '../../../contracts/src/printable-text.ts';
import type { CameraSegment, RenderManifest, Viewport } from '../../../contracts/src/render-manifest.ts';
import { captionLayout, watermarkLayout } from '../frame-at.ts';
import { lowerAudio } from './audio-steps.ts';
import { ffmpegColor, lowerDrawing } from './drawing-steps.ts';
import type { TextFile } from './drawing-steps.ts';
import { DEFAULT_ENCODER_SETTINGS } from './run-plan.ts';
import type { CameraStep, Corners, EncoderSettings, FfmpegRunPlan, Overlay, SceneSource, SceneSteps } from './run-plan.ts';

interface Size {
  width: number;
  height: number;
}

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

function cameraStep(segment: CameraSegment, size: Size): CameraStep {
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
// logo once, however many scenes show it.
export function inputPictures(manifest: RenderManifest): InputPicture[] {
  const pictures: InputPicture[] = [];
  const logos = new Map<string, InputPicture>();
  for (const scene of manifest.scenes) {
    if (scene.picture !== undefined) {
      pictures.push({ path: scene.picture.path, sha256: scene.picture.sha256, place: `scene ${printableLine(scene.id)}`, madeBy: 'decompose' });
    }
    const logo = scene.drawing?.logo?.picture;
    if (logo !== undefined && !logos.has(logo.path)) {
      logos.set(logo.path, { path: logo.path, sha256: logo.sha256, place: 'the logo', madeBy: 'brief' });
    }
  }
  return [...pictures, ...logos.values()];
}

function lowerScenes(manifest: RenderManifest, size: Size, textFiles: TextFile[]): SceneSteps[] {
  const inputPaths = inputPictures(manifest).map((picture) => picture.path);
  const logoPathsStart = manifest.scenes.filter((scene) => scene.picture !== undefined).length;
  let nextPictureInput = 0;
  return manifest.scenes.map((scene, sceneIndex) => {
    const rect = scene.picture_rect;
    // scale and pad take whole pixels.
    const fit = {
      x: Math.round(rect.x * size.width),
      y: Math.round(rect.y * size.height),
      width: Math.round(rect.w * size.width),
      height: Math.round(rect.h * size.height),
    };
    const steps = scene.camera.segments.map((segment) => cameraStep(segment, size));
    let source: SceneSource;
    if (scene.drawing === undefined) {
      source = { kind: 'picture', input: nextPictureInput };
      nextPictureInput += 1;
    } else {
      const logoPath = scene.drawing.logo?.picture.path;
      const logoInput = logoPath === undefined ? -1 : inputPaths.indexOf(logoPath, logoPathsStart);
      source = { kind: 'drawing', drawing: lowerDrawing(scene.drawing, logoInput, sceneIndex, size, textFiles) };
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
function lowerCaptions(manifest: RenderManifest, size: Size, drawn: Drawn): void {
  const style = manifest.captions.style;
  for (const cue of manifest.captions.cues) {
    const view = captionLayout(manifest, cue);
    const firstFrame = cue.start_frame;
    const lastFrame = cue.end_frame - 1;
    drawn.overlays.push({
      kind: 'band',
      x: Math.round(view.band.x * size.width),
      y: Math.round(view.band.y * size.height),
      width: Math.round(view.band.w * size.width),
      height: Math.round(view.band.h * size.height),
      color: ffmpegColor(style.band_color),
      opacity: style.band_opacity,
      firstFrame,
      lastFrame,
    });
    view.lines.forEach((line, lineIndex) => {
      const textFile = cueFileName(cue.index, lineIndex + 1);
      drawn.textFiles.push({ name: textFile, text: line.text });
      drawn.overlays.push({
        kind: 'text',
        textFile,
        fontSizePx: Math.round(view.fontSize * size.height),
        anchor: 'center',
        anchorX: Math.round(line.centerX * size.width),
        baselineY: Math.round(line.baselineY * size.height),
        color: ffmpegColor(style.text_color),
        opacity: 1,
        firstFrame,
        lastFrame,
      });
    });
  }
}

// The watermark is on every frame, drawn last so it sits above the captions.
function lowerWatermark(manifest: RenderManifest, size: Size, drawn: Drawn): void {
  const view = watermarkLayout(manifest);
  if (view === null) {
    return;
  }
  drawn.overlays.push({
    kind: 'band',
    x: Math.round(view.band.x * size.width),
    y: Math.round(view.band.y * size.height),
    width: Math.round(view.band.w * size.width),
    height: Math.round(view.band.h * size.height),
    color: '0x000000',
    opacity: view.bandOpacity,
    firstFrame: null,
    lastFrame: null,
  });
  drawn.textFiles.push({ name: 'watermark.txt', text: view.text });
  drawn.overlays.push({
    kind: 'text',
    textFile: 'watermark.txt',
    fontSizePx: Math.round(view.fontSize * size.height),
    anchor: 'right',
    anchorX: Math.round(view.rightX * size.width),
    baselineY: Math.round(view.baselineY * size.height),
    color: '0xffffff',
    opacity: view.textOpacity,
    firstFrame: null,
    lastFrame: null,
  });
}

export function lowerManifest(manifest: RenderManifest, size: Size, encoder: EncoderSettings = DEFAULT_ENCODER_SETTINGS): FfmpegRunPlan {
  const drawn: Drawn = { overlays: [], textFiles: [] };
  const scenes = lowerScenes(manifest, size, drawn.textFiles);
  // Captions stay in the sidecar files only unless they are burned in.
  if (manifest.captions.burned_in) {
    lowerCaptions(manifest, size, drawn);
  }
  lowerWatermark(manifest, size, drawn);
  const audio = lowerAudio(manifest);
  return {
    width: size.width,
    height: size.height,
    fps: 30,
    totalFrames: manifest.total_frames,
    canvasColor: ffmpegColor(manifest.canvas_color),
    picturePaths: inputPictures(manifest).map((picture) => picture.path),
    scenes,
    overlays: drawn.overlays,
    textFiles: drawn.textFiles,
    encoder: { ...encoder },
    ...(audio === null ? {} : { audio }),
  };
}
