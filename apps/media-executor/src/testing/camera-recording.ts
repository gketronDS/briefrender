// Recordings as a browser's camera gives them, made by FFmpeg: the picture turns from black to
// white at the very moments at which a tone starts, so a test can see whether both still agree.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runTestFfmpeg } from './audio.ts';

// White and loud from 1 to 1.5 seconds, and again from 2.5 to 3.
const IS_ON = (time: string): string => `between(${time},1,1.4999)+between(${time},2.5,2.9999)`;
export const RECORDING_SECONDS = 4;

export interface CameraRecordingOptions {
  size?: string;
  // How much later than the other stream this one starts.
  pictureDelaySeconds?: number;
  soundDelaySeconds?: number;
  // Leaves out every third picture.
  unevenPictures?: boolean;
  // From 1.2 seconds on, the times of these streams are this much later: what a pause leaves.
  jump?: { seconds: number; streams: 'both' | 'sound' };
}

function jumpFilter(seconds: number): string {
  return `setts=ts=if(gte(TS*TB\\,1.2)\\,TS+${seconds}/TB\\,TS)`;
}

// Writes webm (VP8 and Opus) without a stated length, as MediaRecorder does.
export async function writeCameraRecording(path: string, options: CameraRecordingOptions = {}): Promise<void> {
  const { size = '320x240', pictureDelaySeconds = 0, soundDelaySeconds = 0, unevenPictures = false, jump } = options;
  const workFolder = await mkdtemp(join(dirname(path), 'camera-'));
  const together = join(workFolder, 'together.webm');
  const picture = `color=black:s=${size}:r=30:d=${RECORDING_SECONDS},format=yuv420p,geq=lum='if(${IS_ON('T')},235,16)':cb=128:cr=128`;
  const sound = `aevalsrc='if(${IS_ON('t')},0.5*sin(2764*t),0)':s=48000:d=${RECORDING_SECONDS}`;
  const pictures = unevenPictures ? ['-vf', "select='mod(n+2,3)'", '-fps_mode', 'vfr'] : [];
  const encoders = ['-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus'];
  await runTestFfmpeg(['-y', '-f', 'lavfi', '-i', picture, '-f', 'lavfi', '-i', sound, ...pictures, ...encoders, `file:${together}`]);

  const jumps = jump === undefined ? [] : ['-bsf:a', jumpFilter(jump.seconds), ...(jump.streams === 'both' ? ['-bsf:v', jumpFilter(jump.seconds)] : [])];
  const delayed = ['-itsoffset', String(pictureDelaySeconds), '-i', `file:${together}`, '-itsoffset', String(soundDelaySeconds), '-i', `file:${together}`];
  await runTestFfmpeg(['-y', ...delayed, '-map', '0:v', '-map', '1:a', '-c', 'copy', ...jumps, '-live', '1', '-f', 'webm', `file:${path}`]);
  await rm(workFolder, { recursive: true });
}

// The brightness (0 to 255) of each picture of a video, or of one part of it.
export async function brightnessByPicture(videoPath: string, crop = 'null'): Promise<number[]> {
  const workFolder = await mkdtemp(join(tmpdir(), 'briefrender-brightness-'));
  try {
    const rawPath = join(workFolder, 'pictures.gray');
    await runTestFfmpeg(['-i', `file:${videoPath}`, '-map', '0:v:0', '-vf', `${crop},scale=1:1:flags=area,format=gray`, '-f', 'rawvideo', `file:${rawPath}`]);
    return [...(await readFile(rawPath))];
  } finally {
    await rm(workFolder, { recursive: true, force: true });
  }
}

// The places in the list where the value passes the threshold, up or down.
export function changesOf(values: number[], threshold: number): number[] {
  return values.flatMap((value, index) => {
    const previous = values[index - 1] ?? 0;
    return value > threshold === previous > threshold ? [] : [index];
  });
}
