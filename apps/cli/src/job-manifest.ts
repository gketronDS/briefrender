// What `render` makes its video from: deck.json and plan.json in the job folder, and the size of
// each picture they show. The script editor's player reads the same through these functions.
import { open, readFile } from 'node:fs/promises';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { scenePicturePaths } from '../../../packages/render/src/compile-manifest.ts';
import type { PictureSize } from '../../../packages/render/src/compile-manifest.ts';
import { fileErrorCode } from '../../media-executor/src/brief-deck/safe-file.ts';
import { findJobPicture } from '../../media-executor/src/job-picture.ts';
import { readPngSize } from '../../media-executor/src/slide-images.ts';
import { firstProblem } from './input-problem.ts';

// Reads one JSON input. Returns the parsed value, or the sentence that says why it cannot.
export async function readInput<T>(path: string, label: 'deck' | 'plan', kind: string, parse: (raw: unknown) => T): Promise<{ value: T } | { problem: string }> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    const code = fileErrorCode(error);
    if (code === null) throw error;
    return { problem: `Cannot read ${label}: ${path} (${code})` };
  }
  try {
    return { value: parse(JSON.parse(text) as unknown) };
  } catch (error) {
    return { problem: `Cannot read ${label}: ${path} is not ${kind} (${firstProblem(error)})` };
  }
}

// A PNG gives its size in its first 24 bytes, so no more than that is read.
async function readPictureSize(path: string): Promise<PictureSize | null> {
  const file = await open(path, 'r');
  try {
    const header = Buffer.alloc(24);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    return readPngSize(new Uint8Array(header.subarray(0, bytesRead)));
  } finally {
    await file.close();
  }
}

// Each picture the plan's scenes show, measured from its PNG header. A picture that leads out of
// the job folder is not opened; its path goes in `outside`. A picture that cannot be read or is
// not a PNG is left out of `sizes`; the compiler then reports it as picture_unreadable.
export async function measurePictures(folder: string, deck: Deck, plan: VideoPlan): Promise<{ sizes: Map<string, PictureSize>; outside: string[] }> {
  const sizes = new Map<string, PictureSize>();
  const outside: string[] = [];
  for (const path of scenePicturePaths(deck, plan)) {
    try {
      const picture = await findJobPicture(folder, path);
      if (picture.status === 'outside') {
        outside.push(path);
      }
      const size = picture.status === 'found' ? await readPictureSize(picture.realPath) : null;
      if (size !== null) {
        sizes.set(path, size);
      }
    } catch {
      // Left out on purpose; see above.
    }
  }
  return { sizes, outside };
}
