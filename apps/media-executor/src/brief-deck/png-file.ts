// Reads a PNG that a brief or a brand names: only inside the folder of the file that names it,
// never through a symbolic link, and only a complete picture of a size that FFmpeg can hold.
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { isPlainRelativePath } from '../../../../packages/contracts/src/brief.ts';
import { MAX_PICTURE_SIDE_PX } from '../../../../packages/render/src/slide/draw-unit.ts';
import { readPngSize } from '../slide-images.ts';
import { isCompletePng } from './png-check.ts';
import { fileErrorCode, readFileSafely, readingProblem } from './safe-file.ts';

export interface PngPicture {
  png: Uint8Array;
  widthPx: number;
  heightPx: number;
}

export interface PngLimits {
  maxBytes: number;
  // The same limit in words, for a refusal.
  sizeLimit: string;
}

export type PngLoading =
  | { status: 'loaded'; picture: PngPicture }
  // `problem`: the rest of a sentence that starts with the picture's name, with no full stop.
  // `isLink` is true when the path itself is fine but a symbolic link is on the way.
  | { status: 'refused'; reason: 'unsafe' | 'unreadable' | 'not_png'; problem: string; isLink: boolean };

function refused(reason: 'unsafe' | 'unreadable' | 'not_png', problem: string, isLink = false): PngLoading {
  return { status: 'refused', reason, problem, isLink };
}

export async function loadPngInside(folder: string, path: string, limits: PngLimits): Promise<PngLoading> {
  if (!isPlainRelativePath(path)) {
    return refused('unsafe', 'must be a relative path with no ".." and no backslash');
  }
  const fullPath = join(folder, path);
  const isALink = refused('unsafe', 'is reached through a symbolic link; use the picture file itself', true);
  try {
    // The folder itself may be reached through a link (the user chose it); nothing below it may.
    const expectedRealPath = join(await realpath(folder), path);
    if ((await realpath(fullPath)) !== expectedRealPath) {
      return isALink;
    }
  } catch (error) {
    const errorCode = fileErrorCode(error);
    if (errorCode === null) throw error;
    return refused('unreadable', `cannot be read (${errorCode})`);
  }

  const reading = await readFileSafely(fullPath, { maxBytes: limits.maxBytes, refuseSymlink: true });
  if (reading.status === 'failed') {
    return refused('unreadable', readingProblem(reading, limits.sizeLimit));
  }
  const size = readPngSize(reading.bytes);
  if (size === null) {
    return refused('not_png', 'is not a complete PNG picture');
  }
  const longestSide = Math.max(size.width, size.height);
  const shortestSide = Math.min(size.width, size.height);
  if (shortestSide < 1 || longestSide > MAX_PICTURE_SIDE_PX) {
    return refused('not_png', `must be at least 1 and at most ${MAX_PICTURE_SIDE_PX} pixels on each side`);
  }
  // Only now that the size is known to be small, because this unpacks the picture.
  if (!isCompletePng(reading.bytes)) {
    return refused('not_png', 'is not a complete PNG picture');
  }
  return { status: 'loaded', picture: { png: reading.bytes, widthPx: size.width, heightPx: size.height } };
}
