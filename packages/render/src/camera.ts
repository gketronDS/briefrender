// The camera: which part of the frame is shown on each frame of a scene. The rules are
// copied from the reference's pipeline/zoompan.py (aacc dev @ 6b93724), line by line where
// cited, and checked against cases recorded from those very functions
// (packages/render/fixtures/reference/camera-cases.json).
import type { CameraSegment, Rect, Viewport } from '../../contracts/src/render-manifest.ts';
import { FPS, roundHalfToEven } from './frame-time.ts';

// zoompan.py:20, the largest zoom (the smallest window is a tenth of the frame).
export const MAX_ZOOM = 10;

export const FULL_FRAME: Viewport = { zoom: 1, x: 0, y: 0 };

// zoompan.py:31. These kinds move in a straight line to their box; every other kind
// (hold, cut, and any unknown kind) keeps the camera still.
export const INTERPOLATED_KINDS: ReadonlySet<string> = new Set(['pan', 'zoom_in', 'zoom_out']);

// zoompan.py:40-56. The window keeps the frame's shape: it is 1/zoom of the width and of the
// height, sized to the box's larger side, centred on the box and clamped inside the frame.
// The arithmetic is written in the reference's order so results match bit for bit.
export function viewportForBox(box: Rect | null): Viewport {
  if (box === null) {
    return { ...FULL_FRAME };
  }
  const fittedZoom = 1 / Math.max(box.w, box.h, 1 / MAX_ZOOM);
  const zoom = Math.max(fittedZoom, 1);
  const windowSize = 1 / zoom;
  const centerX = box.x + box.w / 2;
  const centerY = box.y + box.h / 2;
  const x = Math.min(Math.max(centerX - windowSize / 2, 0), 1 - windowSize);
  const y = Math.min(Math.max(centerY - windowSize / 2, 0), 1 - windowSize);
  return { zoom, x, y };
}

// Captions are drawn on the lowest 20 % of the screen, wherever the camera is.
const CAPTION_FREE_SHARE = 0.8;

// When the camera moves close to a box low on a slide, the box can fill the screen down to its
// lower edge, under the captions. Such a box is made taller at its lower end, so that the camera
// keeps a little further away and the part that matters ends above the captions. Any other box is
// returned as it is. Not in the reference, so it is only used for slides with a picture placed on them.
export function boxAboveCaptions(box: Rect): Rect {
  const viewport = viewportForBox(box);
  const lowerEdgeOnScreen = (box.y + box.h - viewport.y) * viewport.zoom;
  const isCovered = lowerEdgeOnScreen > CAPTION_FREE_SHARE + 1e-6;
  return isCovered ? { ...box, h: box.h / CAPTION_FREE_SHARE } : box;
}

// A camera move with its box already in frame fractions; start and duration in seconds.
export interface TimedMove {
  kind: string;
  box: Rect | null;
  start: number;
  duration: number;
}

// Copies of the viewports, so no two segments share an object a caller could change.
function segment(start: number, end: number, from: Viewport, to: Viewport): CameraSegment {
  return { scene_start_frame: start, scene_end_frame: end, from: { ...from }, to: { ...to } };
}

// zoompan.py:76-106. Moves become back-to-back segments that fill the scene's frames:
// a move starts at round(start * 30) and ends at round((start + duration) * 30), both clamped
// to the scene and never before the previous move's end; a gap or an early end is a hold.
// A start of 1e308 seconds gives Infinity here and is clamped to the scene's end
// (the reference raises OverflowError on it instead).
export function cameraTimeline(moves: TimedMove[], totalFrames: number): CameraSegment[] {
  const segments: CameraSegment[] = [];
  let current: Viewport = FULL_FRAME;
  let cursor = 0;
  for (const move of moves) {
    const start = Math.max(cursor, Math.min(roundHalfToEven(move.start * FPS), totalFrames));
    const end = Math.max(start, Math.min(roundHalfToEven((move.start + move.duration) * FPS), totalFrames));
    if (start > cursor) {
      segments.push(segment(cursor, start, current, current));
    }
    let target: Viewport;
    if (INTERPOLATED_KINDS.has(move.kind)) {
      // A move with no box goes to the full frame (the zoom_out default).
      target = viewportForBox(move.box);
      if (end > start) {
        segments.push(segment(start, end, current, target));
      }
    } else {
      // A still kind sits on its box, or where the camera already is when it has none.
      target = move.box !== null ? viewportForBox(move.box) : current;
      if (end > start) {
        segments.push(segment(start, end, target, target));
      }
    }
    current = target;
    cursor = Math.max(cursor, end);
  }
  if (cursor < totalFrames || segments.length === 0) {
    segments.push(segment(cursor, totalFrames, current, current));
  }
  return segments;
}

// The viewport on one frame of the scene: from + ((to - from) * k) / length for each field,
// where k counts frames from the segment's start. So a segment starts exactly at `from` and
// never reaches `to` inside itself (the next segment starts there).
export function viewportAt(segments: CameraSegment[], sceneFrame: number): Viewport {
  const lastSegment = segments[segments.length - 1];
  const sceneEnd = lastSegment === undefined ? 0 : lastSegment.scene_end_frame;
  if (!Number.isInteger(sceneFrame) || sceneFrame < 0 || sceneFrame >= sceneEnd) {
    throw new RangeError(`frame ${sceneFrame} is not a frame of this scene (0 to ${sceneEnd - 1})`);
  }
  const covering = segments.find((candidate) => sceneFrame < candidate.scene_end_frame);
  if (covering === undefined) {
    throw new RangeError(`no camera segment covers frame ${sceneFrame}`);
  }
  const k = sceneFrame - covering.scene_start_frame;
  const length = covering.scene_end_frame - covering.scene_start_frame;
  const along = (fromValue: number, toValue: number): number => fromValue + ((toValue - fromValue) * k) / length;
  return {
    zoom: along(covering.from.zoom, covering.to.zoom),
    x: along(covering.from.x, covering.to.x),
    y: along(covering.from.y, covering.to.y),
  };
}

// The part of the frame a viewport shows, as a rectangle in frame fractions.
export function shownRect(viewport: Viewport): Rect {
  return { x: viewport.x, y: viewport.y, w: 1 / viewport.zoom, h: 1 / viewport.zoom };
}
