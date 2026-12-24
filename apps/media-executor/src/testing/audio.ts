// Test helpers for sound: WAV files written in plain TypeScript, and the loudness of a video's
// audio track, frame by frame.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { SceneClip } from '../../../../packages/render/src/scene-timing.ts';
import { runNativeProgram } from '../native-program.ts';

const SAMPLE_RATE = 48_000;
const SAMPLES_PER_FRAME = SAMPLE_RATE / 30;

// A 16-bit mono WAV of a steady tone at half volume; 0 Hz gives silence.
export function toneWav(frequencyHz: number, durationMs: number, sampleRate = SAMPLE_RATE): Buffer {
  const sampleCount = Math.round((durationMs * sampleRate) / 1000);
  const bytes = Buffer.alloc(44 + sampleCount * 2);
  bytes.write('RIFF', 0, 'latin1');
  bytes.writeUInt32LE(36 + sampleCount * 2, 4);
  bytes.write('WAVEfmt ', 8, 'latin1');
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(sampleRate, 24);
  bytes.writeUInt32LE(sampleRate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36, 'latin1');
  bytes.writeUInt32LE(sampleCount * 2, 40);
  for (let index = 0; index < sampleCount; index += 1) {
    const value = Math.sin((2 * Math.PI * frequencyHz * index) / sampleRate);
    bytes.writeInt16LE(Math.round(value * 16_384), 44 + index * 2);
  }
  return bytes;
}

// Writes the tone into the job folder and describes it the way the compiler wants it.
export async function writeToneClip(jobFolder: string, path: string, frequencyHz: number, durationMs: number): Promise<SceneClip> {
  const bytes = toneWav(frequencyHz, durationMs);
  await mkdir(dirname(join(jobFolder, path)), { recursive: true });
  await writeFile(join(jobFolder, path), bytes);
  return { path, sha256: createHash('sha256').update(bytes).digest('hex'), durationMs };
}

export async function runTestFfmpeg(args: string[]): Promise<void> {
  const run = await runNativeProgram('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', ...args], { timeoutMs: 180_000 });
  if (run.outcome !== 'finished') {
    throw new Error(`ffmpeg failed in a test helper: ${JSON.stringify(run)}`);
  }
}

// The loudness (root mean square, 0 to 1) of the audio during each video frame.
export async function loudnessByFrame(videoPath: string): Promise<number[]> {
  const workDir = await mkdtemp(join(tmpdir(), 'briefrender-loudness-'));
  try {
    const rawPath = join(workDir, 'audio.s16');
    await runTestFfmpeg(['-i', `file:${videoPath}`, '-map', '0:a:0', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', `file:${rawPath}`]);
    const raw = await readFile(rawPath);
    const frameBytes = SAMPLES_PER_FRAME * 2;
    const loudness: number[] = [];
    for (let start = 0; start + frameBytes <= raw.length; start += frameBytes) {
      let sumOfSquares = 0;
      for (let offset = start; offset < start + frameBytes; offset += 2) {
        const sample = raw.readInt16LE(offset) / 32_768;
        sumOfSquares += sample * sample;
      }
      loudness.push(Math.sqrt(sumOfSquares / SAMPLES_PER_FRAME));
    }
    return loudness;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
