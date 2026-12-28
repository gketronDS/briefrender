// Camera files for tests, made by FFmpeg: one whose pictures tell their own number by their gray
// level, one with a disc that shows whether the picture was cut and scaled right, and one of a
// known colour.
import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { PresenterFace } from '../../../../packages/render/src/presenter-layout.ts';
import { runTestFfmpeg } from './audio.ts';

// Two neighbouring pictures are 13 levels apart, far more than the compression moves a flat
// gray, and the levels start again only after 16 pictures: one shown a frame early or late is seen.
const LEVEL_STEP = 13;
const LEVEL_COUNT = 16;
const FIRST_LEVEL = 24;

// The brightness (Y) of picture `pictureIndex`.
export function pictureLevel(pictureIndex: number): number {
  return FIRST_LEVEL + LEVEL_STEP * (pictureIndex % LEVEL_COUNT);
}

const BT709_TAGS = 'setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709';

async function describeFace(jobFolder: string, path: string, face: Omit<PresenterFace, 'path' | 'sha256'>): Promise<PresenterFace> {
  const sha256 = createHash('sha256').update(await readFile(join(jobFolder, path))).digest('hex');
  return { path, sha256, ...face };
}

export interface CameraFileOptions {
  widthPx: number;
  heightPx: number;
  pictureCount: number;
  audioSha256: string;
}

async function encode(jobFolder: string, path: string, source: string, filters: string[], options: CameraFileOptions): Promise<PresenterFace> {
  const { widthPx, heightPx, pictureCount, audioSha256 } = options;
  await mkdir(dirname(join(jobFolder, path)), { recursive: true });
  const encoder = ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '10'];
  await runTestFfmpeg(['-y', '-f', 'lavfi', '-i', source, '-vf', filters.join(','), '-frames:v', String(pictureCount), ...encoder, `file:${join(jobFolder, path)}`]);
  return describeFace(jobFolder, path, { durationMs: Math.round((pictureCount * 1000) / 30), widthPx, heightPx, audioSha256 });
}

// Gray levels by picture number; or, with `withDisc`, a black disc on white in every picture, as
// wide as the shorter side. The middle square then holds a disc that touches its four edges.
export async function writeNumberedCamera(jobFolder: string, path: string, options: CameraFileOptions & { withDisc?: boolean }): Promise<PresenterFace> {
  const { widthPx, heightPx, withDisc = false } = options;
  const level = `${FIRST_LEVEL}+${LEVEL_STEP}*mod(N,${LEVEL_COUNT})`;
  const isInDisc = `lte(hypot(X+0.5-W/2,Y+0.5-H/2),min(W,H)/2)`;
  const brightness = withDisc ? `if(${isInDisc},16,235)` : level;
  const source = `nullsrc=s=${widthPx}x${heightPx}:r=30`;
  const filters = ['format=yuv420p', `geq=lum='${brightness}':cb=128:cr=128`, BT709_TAGS];
  return encode(jobFolder, path, source, filters, options);
}

// One flat colour. `rule` is how the file stores it: as the export does, or with the SD rule and
// full range, as some cameras do. Both are written in the file's tags.
export async function writeColourCamera(jobFolder: string, path: string, colour: string, rule: 'bt709' | 'sd_full_range', options: CameraFileOptions): Promise<PresenterFace> {
  const source = `color=${colour}:s=${options.widthPx}x${options.heightPx}:r=30,format=gbrp`;
  const filters =
    rule === 'bt709'
      ? ['scale=out_color_matrix=bt709:out_range=tv', 'format=yuv420p', BT709_TAGS]
      : ['scale=out_color_matrix=bt601:out_range=pc', 'format=yuvj420p', 'setparams=range=pc:color_primaries=smpte170m:color_trc=smpte170m:colorspace=smpte170m'];
  return encode(jobFolder, path, source, filters, options);
}
