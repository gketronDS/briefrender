// One decoded frame of a video as RGB, and small questions about it, for tests that check what
// was drawn where.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runFfmpeg } from './markers.ts';
import type { Pixels } from './png.ts';

export async function decodeVideoFrame(videoPath: string, size: { width: number; height: number }, frameNumber: number): Promise<Pixels> {
  const workDir = await mkdtemp(join(tmpdir(), 'briefrender-frame-'));
  try {
    const rawPath = join(workDir, 'frame.rgb');
    await runFfmpeg(['-i', `file:${videoPath}`, '-vf', `select='eq(n,${frameNumber})'`, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', `file:${rawPath}`]);
    const rgb = new Uint8Array(await readFile(rawPath));
    if (rgb.length !== size.width * size.height * 3) {
      throw new Error(`frame ${frameNumber} of ${videoPath} has ${rgb.length} bytes`);
    }
    return { ...size, rgb };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

export function pixelAt(picture: Pixels, x: number, y: number): number[] {
  const at = (y * picture.width + x) * 3;
  return [...picture.rgb.subarray(at, at + 3)];
}

// How far a channel may be from the background before the pixel counts as drawn: more than the
// video's compression moves a flat colour.
const INK_THRESHOLD = 40;

export function isInk(pixel: number[], background: string): boolean {
  const channels = [1, 3, 5].map((start) => Number.parseInt(background.slice(start, start + 2), 16));
  return channels.some((channel, index) => Math.abs((pixel[index] ?? 0) - channel) > INK_THRESHOLD);
}

// The smallest box around everything drawn in an area, or null when nothing is. The right and
// bottom edges are the first pixel after the ink.
export function inkBounds(picture: Pixels, background: string, area: { x: number; y: number; width: number; height: number }) {
  let bounds: { left: number; top: number; right: number; bottom: number } | null = null;
  for (let y = area.y; y < area.y + area.height; y += 1) {
    for (let x = area.x; x < area.x + area.width; x += 1) {
      if (isInk(pixelAt(picture, x, y), background)) {
        bounds ??= { left: x, top: y, right: x + 1, bottom: y + 1 };
        bounds = { left: Math.min(bounds.left, x), top: bounds.top, right: Math.max(bounds.right, x + 1), bottom: y + 1 };
      }
    }
  }
  return bounds;
}
