// Test helpers for exports: pictures with black marker squares at known places, decoding
// frames back out of a video, and measuring where the markers landed against frameAt.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FrameView } from '../../../../packages/render/src/frame-at.ts';
import { runNativeProgram } from '../native-program.ts';

const FFMPEG_TIMEOUT_MS = 180_000;

// Tests that need FFmpeg fail with this sentence when it is absent; they never skip (D21).
export async function assertFfmpegInstalled(): Promise<void> {
  const ffmpeg = await runNativeProgram('ffmpeg', ['-hide_banner', '-version'], { timeoutMs: 30_000 });
  const ffprobe = await runNativeProgram('ffprobe', ['-version'], { timeoutMs: 30_000 });
  if (ffmpeg.outcome !== 'finished' || ffprobe.outcome !== 'finished') {
    throw new Error('These tests need FFmpeg 6.1 or later (ffmpeg and ffprobe on PATH); install it, for example with: sudo apt-get install ffmpeg');
  }
}

export async function runFfmpeg(args: string[]): Promise<void> {
  const run = await runNativeProgram('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', ...args], { timeoutMs: FFMPEG_TIMEOUT_MS });
  if (run.outcome !== 'finished') {
    throw new Error(`ffmpeg failed in a test helper: ${JSON.stringify(run)}`);
  }
}

// Picture pixels.
export interface MarkerSquare {
  x: number;
  y: number;
  size: number;
}

const MARKER_SIZE = 16;
const MARKER_STEP = 64;
const MARKER_START = 24;

// 16x16 squares every 64 px from (24, 24), only those wholly inside the picture.
export function markerSquares(width: number, height: number): MarkerSquare[] {
  const squares: MarkerSquare[] = [];
  for (let y = MARKER_START; y + MARKER_SIZE <= height; y += MARKER_STEP) {
    for (let x = MARKER_START; x + MARKER_SIZE <= width; x += MARKER_STEP) {
      squares.push({ x, y, size: MARKER_SIZE });
    }
  }
  return squares;
}

// A white picture with black squares, one PNG frame made by FFmpeg (lavfi white + drawbox).
export async function writeMarkerPicture(path: string, width: number, height: number): Promise<void> {
  const boxes = markerSquares(width, height).map((square) => `drawbox=x=${square.x}:y=${square.y}:w=${square.size}:h=${square.size}:color=black:t=fill`);
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', `color=white:s=${width}x${height}`, '-vf', boxes.join(','), '-frames:v', '1', `file:${path}`]);
}

// Decodes frames fromFrame, fromFrame + everyNth, ... as 8-bit gray, by frame number.
export async function decodeGrayFrames(videoPath: string, width: number, height: number, everyNth: number, fromFrame = 0): Promise<Map<number, Uint8Array>> {
  const workDir = await mkdtemp(join(tmpdir(), 'briefrender-frames-'));
  try {
    const rawPath = join(workDir, 'frames.gray');
    const select = `select='gte(n,${fromFrame})*not(mod(n-${fromFrame},${everyNth}))'`;
    await runFfmpeg(['-i', `file:${videoPath}`, '-vf', select, '-fps_mode', 'passthrough', '-pix_fmt', 'gray', '-f', 'rawvideo', `file:${rawPath}`]);
    const raw = new Uint8Array(await readFile(rawPath));
    const frameBytes = width * height;
    const frames = new Map<number, Uint8Array>();
    for (let index = 0; index * frameBytes < raw.length; index += 1) {
      frames.set(fromFrame + index * everyNth, raw.slice(index * frameBytes, (index + 1) * frameBytes));
    }
    return frames;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

// A picture of one colour ('0xRRGGBB'), written as an ordinary RGB PNG.
export async function writeColourPicture(path: string, width: number, height: number, colour: string): Promise<void> {
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', `color=${colour}:s=${width}x${height},format=rgb24`, '-frames:v', '1', `file:${path}`]);
}

// One frame as 8-bit RGB, converted with the HD rule (bt709), as a player does for a file tagged so.
export async function decodeRgbFrame(videoPath: string, frameNumber: number): Promise<Uint8Array> {
  const workDir = await mkdtemp(join(tmpdir(), 'briefrender-frames-'));
  try {
    const rawPath = join(workDir, 'frame.rgb');
    const filters = `select='eq(n,${frameNumber})',scale=in_color_matrix=bt709:in_range=tv,format=gbrp,format=rgb24`;
    await runFfmpeg(['-i', `file:${videoPath}`, '-vf', filters, '-frames:v', '1', '-f', 'rawvideo', `file:${rawPath}`]);
    return new Uint8Array(await readFile(rawPath));
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

interface Edges {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

// Where frameAt says a marker's edges are, in output pixels.
function predictedEdges(square: MarkerSquare, view: FrameView, picture: { width: number; height: number }, width: number, height: number): Edges {
  const rect = view.pictureRect;
  const shown = view.shownRect;
  const toX = (px: number): number => ((rect.x + (px / picture.width) * rect.w - shown.x) / shown.w) * width;
  const toY = (py: number): number => ((rect.y + (py / picture.height) * rect.h - shown.y) / shown.h) * height;
  return { left: toX(square.x), right: toX(square.x + square.size), top: toY(square.y), bottom: toY(square.y + square.size) };
}

function overlaps(edges: Edges, band: { x: number; y: number; w: number; h: number } | null, width: number, height: number, margin: number): boolean {
  if (band === null) {
    return false;
  }
  const bandLeft = band.x * width - margin;
  const bandRight = (band.x + band.w) * width + margin;
  const bandTop = band.y * height - margin;
  const bandBottom = (band.y + band.h) * height + margin;
  return edges.right > bandLeft && edges.left < bandRight && edges.bottom > bandTop && edges.top < bandBottom;
}

// Darkness of a gray value in video range: 0 for white (235), 1 for black (16).
function darkness(gray: number): number {
  return Math.min(1, Math.max(0, (235 - gray) / 219));
}

// Measured edges along one axis, from the coverage of each line (column or row) of the window:
// the leading edge is where the uncovered lines before the centre end, the trailing edge where
// the covered lines from the centre on end. Sub-pixel because coverage is fractional.
function measureAxis(coverage: (line: number) => number, windowStart: number, windowEnd: number, centre: number): [number, number] {
  let leading = windowStart;
  for (let line = windowStart; line < centre; line += 1) {
    leading += 1 - coverage(line);
  }
  let trailing = centre;
  for (let line = centre; line < windowEnd; line += 1) {
    trailing += coverage(line);
  }
  return [leading, trailing];
}

function measureMarker(gray: Uint8Array, width: number, height: number, predicted: Edges): Edges {
  const size = predicted.right - predicted.left;
  const grow = Math.max(4, Math.floor(0.3 * size));
  const windowLeft = Math.max(0, Math.floor(predicted.left - grow));
  const windowRight = Math.min(width, Math.ceil(predicted.right + grow));
  const windowTop = Math.max(0, Math.floor(predicted.top - grow));
  const windowBottom = Math.min(height, Math.ceil(predicted.bottom + grow));
  // Coverage is averaged over the middle half of the square, away from its corners.
  const rowsFrom = Math.ceil(predicted.top + (predicted.bottom - predicted.top) / 4);
  const rowsTo = Math.floor(predicted.bottom - (predicted.bottom - predicted.top) / 4);
  const colsFrom = Math.ceil(predicted.left + size / 4);
  const colsTo = Math.floor(predicted.right - size / 4);
  const columnCoverage = (column: number): number => {
    let sum = 0;
    for (let row = rowsFrom; row < rowsTo; row += 1) {
      sum += darkness(gray[row * width + column] ?? 255);
    }
    return sum / Math.max(1, rowsTo - rowsFrom);
  };
  const rowCoverage = (row: number): number => {
    let sum = 0;
    for (let column = colsFrom; column < colsTo; column += 1) {
      sum += darkness(gray[row * width + column] ?? 255);
    }
    return sum / Math.max(1, colsTo - colsFrom);
  };
  const centreColumn = Math.floor((predicted.left + predicted.right) / 2);
  const centreRow = Math.floor((predicted.top + predicted.bottom) / 2);
  const [left, right] = measureAxis(columnCoverage, windowLeft, windowRight, centreColumn);
  const [top, bottom] = measureAxis(rowCoverage, windowTop, windowBottom, centreRow);
  return { left, right, top, bottom };
}

// The largest edge error, in output pixels, over the markers wholly inside the frame (3 px
// margin), at least 8 px wide and not under the caption band or the watermark.
export function markerEdgeError(
  gray: Uint8Array,
  width: number,
  height: number,
  view: FrameView,
  picture: { width: number; height: number },
): { maxErrorPx: number; markersMeasured: number } {
  let maxErrorPx = 0;
  let markersMeasured = 0;
  for (const square of markerSquares(picture.width, picture.height)) {
    const predicted = predictedEdges(square, view, picture, width, height);
    const isInside = predicted.left >= 3 && predicted.top >= 3 && predicted.right <= width - 3 && predicted.bottom <= height - 3;
    const isBigEnough = predicted.right - predicted.left >= 8;
    const grow = Math.max(4, Math.floor(0.3 * (predicted.right - predicted.left)));
    const isCovered = overlaps(predicted, view.caption?.band ?? null, width, height, grow) || overlaps(predicted, view.watermark?.band ?? null, width, height, grow);
    if (!isInside || !isBigEnough || isCovered) {
      continue;
    }
    const measured = measureMarker(gray, width, height, predicted);
    const errors = [measured.left - predicted.left, measured.right - predicted.right, measured.top - predicted.top, measured.bottom - predicted.bottom];
    maxErrorPx = Math.max(maxErrorPx, ...errors.map(Math.abs));
    markersMeasured += 1;
  }
  return { maxErrorPx, markersMeasured };
}
