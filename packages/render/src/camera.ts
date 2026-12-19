// SPIKE for the first demo; the planned render step replaces it.
//
// Geometry and timing for the camera, as pure functions: how many frames a scene
// has, where the slide sits in the frame, and the camera segments (in frames) that
// a scene's moves become. The rules copy the reference (step3-facts.md section 4)
// and decisions D5, D7 and D8.

export const FPS = 30;

// What the camera shows: `zoom` 1 is the full frame; `x` and `y` are the top-left
// corner of the shown window as fractions (0-1) of the frame's width and height.
export interface Viewport {
  zoom: number;
  x: number;
  y: number;
}

// A box as fractions (0-1): of the slide in the plan, of the frame after mapping.
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

// A stretch of frames [startFrame, endFrame) in a scene; the camera goes in a straight
// line from `from` to `to` (a hold has from equal to to).
export interface CameraSegment {
  startFrame: number;
  endFrame: number;
  from: Viewport;
  to: Viewport;
}

// The move kinds that travel; every other kind holds (reference rule).
const MOVING_KINDS = new Set(['pan', 'zoom_in', 'zoom_out']);
// The reference never zooms past 10 (a box side smaller than 0.1 counts as 0.1).
const SMALLEST_BOX_SIDE = 0.1;

export const FULL_FRAME: Viewport = Object.freeze({ zoom: 1, x: 0, y: 0 });

// A scene of `duration` seconds lasts max(1, round(duration * 30)) frames.
export function sceneFrameCount(durationSeconds: number): number {
  return Math.max(1, Math.round(durationSeconds * FPS));
}

// The viewport that frames a box (fractions of the frame); no box means full frame.
export function viewportFromBox(box: Box | null): Viewport {
  if (box === null) {
    return FULL_FRAME;
  }
  const zoom = Math.max(1, 1 / Math.max(box.w, box.h, SMALLEST_BOX_SIDE));
  // The window keeps the frame's shape: 1/zoom of its width and of its height.
  const windowSide = 1 / zoom;
  const centreX = box.x + box.w / 2;
  const centreY = box.y + box.h / 2;
  return {
    zoom,
    x: clamp(centreX - windowSide / 2, 0, 1 - windowSide),
    y: clamp(centreY - windowSide / 2, 0, 1 - windowSide),
  };
}

// Where a picture of imageWidth x imageHeight sits when fitted inside the frame,
// keeping its shape and centred (D7: fit, never squash). Whole pixels; sizes even
// so that every encoder accepts them.
export interface FitRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function fitInside(imageWidth: number, imageHeight: number, frameWidth: number, frameHeight: number): FitRect {
  const scale = Math.min(frameWidth / imageWidth, frameHeight / imageHeight);
  const width = Math.min(frameWidth, evenAtLeastTwo(imageWidth * scale));
  const height = Math.min(frameHeight, evenAtLeastTwo(imageHeight * scale));
  return {
    x: Math.floor((frameWidth - width) / 2),
    y: Math.floor((frameHeight - height) / 2),
    width,
    height,
  };
}

// The plan's boxes are fractions of the slide; the camera works in fractions of the
// frame. For a slide that fills the frame this changes nothing.
export function slideBoxToFrameBox(box: Box, fit: FitRect, frameWidth: number, frameHeight: number): Box {
  return {
    x: (fit.x + box.x * fit.width) / frameWidth,
    y: (fit.y + box.y * fit.height) / frameHeight,
    w: (box.w * fit.width) / frameWidth,
    h: (box.h * fit.height) / frameHeight,
  };
}

// One camera move as the plan gives it, with its box already in frame fractions.
export interface MoveInFrame {
  kind: string;
  box: Box | null;
  start: number;
  duration: number;
}

// Turns a scene's moves into segments that tile [0, frameCount) exactly.
// Reference rules: a move starts at round(start * 30) and ends at
// round((start + duration) * 30), clamped to the scene and never before the
// previous move's end; gaps and an early end are holds; the camera starts on the
// full frame.
export function cameraSegments(moves: MoveInFrame[], frameCount: number): CameraSegment[] {
  const segments: CameraSegment[] = [];
  let current: Viewport = FULL_FRAME;
  let cursor = 0;

  for (const move of moves) {
    const startFrame = clamp(Math.round(move.start * FPS), cursor, frameCount);
    const endFrame = clamp(Math.round((move.start + move.duration) * FPS), startFrame, frameCount);
    if (startFrame > cursor) {
      segments.push(hold(cursor, startFrame, current));
    }
    if (MOVING_KINDS.has(move.kind)) {
      const target = viewportFromBox(move.box);
      if (endFrame > startFrame) {
        segments.push({ startFrame, endFrame, from: current, to: target });
      }
      // A zero-length move is a jump: the camera is at the target from here on.
      current = target;
    } else if (endFrame > startFrame) {
      segments.push(hold(startFrame, endFrame, current));
    }
    cursor = Math.max(cursor, endFrame);
  }
  if (cursor < frameCount) {
    segments.push(hold(cursor, frameCount, current));
  }
  return segments;
}

// The viewport at one frame of a scene (used by tests and by the FFmpeg expression).
export function viewportAt(segments: CameraSegment[], frame: number): Viewport {
  const segment = segments.find((candidate) => frame < candidate.endFrame) ?? segments[segments.length - 1];
  if (segment === undefined) {
    return FULL_FRAME;
  }
  const progress = (frame - segment.startFrame) / (segment.endFrame - segment.startFrame);
  return {
    zoom: lerp(segment.from.zoom, segment.to.zoom, progress),
    x: lerp(segment.from.x, segment.to.x, progress),
    y: lerp(segment.from.y, segment.to.y, progress),
  };
}

function hold(startFrame: number, endFrame: number, at: Viewport): CameraSegment {
  return { startFrame, endFrame, from: at, to: at };
}

function lerp(from: number, to: number, progress: number): number {
  return from + (to - from) * progress;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}

function evenAtLeastTwo(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2);
}
