// SPIKE for the first demo; the planned render step replaces it.
//
// The pure part of a render: from the plan, the deck and the slide pictures' sizes
// to per-scene frames, camera segments and caption cues. No files, no FFmpeg.
import type { Deck } from '../../contracts/src/deck.ts';
import type { VideoPlan } from '../../contracts/src/video-plan.ts';
import { cameraSegments, fitInside, sceneFrameCount, slideBoxToFrameBox } from './camera.ts';
import type { CameraSegment, FitRect, MoveInFrame } from './camera.ts';
import { cutIntoCueLines, placeCues } from './captions.ts';
import type { Cue } from './captions.ts';

export interface CompiledScene {
  sceneId: string;
  unitId: string;
  // Relative to the job folder, as the deck records it.
  picturePath: string;
  startFrame: number;
  frameCount: number;
  segments: CameraSegment[];
}

export interface CompiledVideo {
  scenes: CompiledScene[];
  cues: Cue[];
  totalFrames: number;
}

export interface PictureSize {
  width: number;
  height: number;
}

export type PictureLookup =
  | { status: 'found'; picturePath: string }
  | { status: 'missing'; unitId: string };

// The slide picture of a scene's source unit, or which unit has none.
export function pictureForScene(deck: Deck, unitId: string): PictureLookup {
  const unit = deck.units.find((candidate) => candidate.id === unitId);
  const picturePath = unit?.background?.path ?? null;
  if (picturePath === null) {
    return { status: 'missing', unitId };
  }
  return { status: 'found', picturePath };
}

// `sizes` maps each picture path to its pixel size; the fit decides how the plan's
// slide-fraction boxes land in the frame.
export function compileVideo(
  plan: VideoPlan,
  deck: Deck,
  sizes: ReadonlyMap<string, PictureSize>,
  width: number,
  height: number,
): CompiledVideo {
  const scenes: CompiledScene[] = [];
  const cues: Cue[] = [];
  let startFrame = 0;

  for (const scene of plan.scenes) {
    const lookup = pictureForScene(deck, scene.source_unit_id);
    if (lookup.status === 'missing') {
      throw new Error(`scene ${scene.id} has no slide picture (unit ${scene.source_unit_id})`);
    }
    const size = sizes.get(lookup.picturePath);
    if (size === undefined) {
      throw new Error(`no size known for ${lookup.picturePath}`);
    }
    const fit = fitInside(size.width, size.height, width, height);
    const frameCount = sceneFrameCount(scene.duration);
    const moves: MoveInFrame[] = scene.focus_order.map((move) => ({
      kind: move.kind,
      box: move.bbox === null ? null : slideBoxToFrameBox(move.bbox, fit, width, height),
      start: move.start,
      duration: move.duration,
    }));
    scenes.push({
      sceneId: scene.id,
      unitId: scene.source_unit_id,
      picturePath: lookup.picturePath,
      startFrame,
      frameCount,
      segments: cameraSegments(moves, frameCount),
    });
    cues.push(...placeCues(cutIntoCueLines(scene.narration.text), startFrame, frameCount));
    startFrame += frameCount;
  }
  return { scenes, cues, totalFrames: startFrame };
}

// The same fit on the supersampled canvas FFmpeg works on.
export function fitOnCanvas(size: PictureSize, width: number, height: number, supersample: number): FitRect {
  return fitInside(size.width, size.height, width * supersample, height * supersample);
}
