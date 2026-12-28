// The program that runs INSIDE the container: gets a manifest and its files on standard input,
// makes the video as `render` does outside, and answers on standard output (video-task-format.ts).
// FFmpeg opens a stranger's pictures, sounds and camera videos only here.
//
// The copy of the job folder is a temporary one, which goes away with the container.
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parseRenderManifest } from '../../../../packages/contracts/src/render-manifest.ts';
import type { RenderManifest } from '../../../../packages/contracts/src/render-manifest.ts';
import { CAPTION_FONT_PATH } from '../../../../packages/render/src/font-metrics.ts';
import { exportVideo, findPresenterProblem, specialNeeds } from '../ffmpeg-export.ts';
import { checkFfmpeg, DEFAULT_FFMPEG_TOOLS } from '../ffmpeg-tools.ts';
import type { ExportFailure } from '../ffmpeg-tools.ts';
import { encodeMessage } from './read-task-format.ts';
import { MessageReader, placeInFolder, VideoRequestSchema } from './video-task-format.ts';
import type { VideoAnswer } from './video-task-format.ts';

const MAX_MESSAGE_LENGTH = 2000;

export async function answerVideoRequest(input: AsyncIterable<Buffer>, output: Writable): Promise<void> {
  const reader = new MessageReader(input);
  const request = VideoRequestSchema.parse(await reader.header());
  const manifest = parseRenderManifest(request.manifest);

  const jobFolder = await realpath(await mkdtemp(join(tmpdir(), 'briefrender-job-')));
  try {
    for (const { path, size } of request.files) {
      const place = placeInFolder(jobFolder, path);
      if (place === null) {
        throw new Error('a file of the job lies outside its folder');
      }
      await mkdir(dirname(place), { recursive: true });
      await pipeline(reader.bytes(size), createWriteStream(place));
    }
    if (request.task === 'check') {
      await send(output, await checkOnly(jobFolder, manifest, request.encoder.encoder));
      return;
    }
    const exported = await exportVideo({ jobFolder, manifest, size: request.size, encoder: request.encoder, outputFileName: 'video.mp4', fontPath: CAPTION_FONT_PATH });
    if (exported.status === 'failed') {
      await send(output, failure(exported));
      return;
    }
    const { build, probe, audioProbe, videoPath } = exported;
    await send(output, { status: 'exported', build, probe, ...(audioProbe === undefined ? {} : { audioProbe }) });
    await pipeline(createReadStream(videoPath), output, { end: false });
  } finally {
    await rm(jobFolder, { recursive: true, force: true });
  }
}

async function checkOnly(jobFolder: string, manifest: RenderManifest, encoder: string): Promise<VideoAnswer> {
  const checked = await checkFfmpeg(DEFAULT_FFMPEG_TOOLS, encoder, specialNeeds(manifest));
  if (checked.status === 'failed') {
    return { status: 'unusable', message: checked.message };
  }
  const problem = await findPresenterProblem(jobFolder, manifest);
  return problem === null ? { status: 'usable' } : { status: 'unusable', message: problem.slice(0, MAX_MESSAGE_LENGTH) };
}

function failure({ code, message }: ExportFailure): VideoAnswer {
  return { status: 'failed', code, message: message.slice(0, MAX_MESSAGE_LENGTH) };
}

function send(output: Writable, answer: VideoAnswer): Promise<void> {
  return new Promise((resolve, reject) => {
    output.write(encodeMessage(answer, []), (error) => (error ? reject(error) : resolve()));
  });
}

if (import.meta.main) {
  await answerVideoRequest(process.stdin, process.stdout);
}
