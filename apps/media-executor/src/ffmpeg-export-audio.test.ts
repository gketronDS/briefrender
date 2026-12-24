// Real exports with an audio track, at 720p. Needs FFmpeg.
import assert from 'node:assert/strict';
import { cp, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { RenderManifest } from '../../../packages/contracts/src/render-manifest.ts';
import { DEFAULT_ENCODER_SETTINGS, OUTPUT_SIZES } from '../../../packages/render/src/ffmpeg/run-plan.ts';
import { CAPTION_FONT_PATH } from '../../../packages/render/src/font-metrics.ts';
import { exportVideo } from './ffmpeg-export.ts';
import type { ExportRequest } from './ffmpeg-export.ts';
import { loudnessByFrame, writeToneClip } from './testing/audio.ts';
import { compileMarkerJob, writeMarkerJob } from './testing/marker-job.ts';
import { assertFfmpegInstalled } from './testing/markers.ts';

await assertFfmpegInstalled();

const SIZE = OUTPUT_SIZES['720p'];
const PLAIN = { burnedCaptions: false, watermarkText: null };
const LOUD = 0.1;
const SILENT = 0.001;

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-export-audio-test-'));
after(() => rm(scratch, { recursive: true, force: true }));
const job = join(scratch, 'job');
await writeMarkerJob(job);

function request(jobFolder: string, manifest: RenderManifest): ExportRequest {
  return { jobFolder, manifest, size: SIZE, encoder: DEFAULT_ENCODER_SETTINGS, outputFileName: 'video.mp4', fontPath: CAPTION_FONT_PATH };
}

// Three clips of odd lengths, so no scene boundary falls where the plan put it.
const clips = new Map([
  ['scn_01', await writeToneClip(job, 'voice/scn_01.wav', 440, 2337)],
  ['scn_02', await writeToneClip(job, 'voice/scn_02.wav', 440, 1789)],
  ['scn_03', await writeToneClip(job, 'voice/scn_03.wav', 440, 1111)],
]);
const threeClips = await compileMarkerJob(job, PLAIN, clips);
const spoken = await exportVideo(request(job, threeClips));

test('each clip starts on its scene first frame and is over before the tail ends', async () => {
  assert.ok(spoken.status === 'exported');
  const loudness = await loudnessByFrame(spoken.videoPath);
  for (const scene of threeClips.scenes) {
    const audioFrames = Math.floor(((scene.audio?.duration_ms ?? 0) * 30) / 1000);
    const middle = loudness.slice(scene.first_frame + 1, scene.first_frame + audioFrames - 1);
    assert.ok(Math.min(...middle) > LOUD, `scene ${scene.id} is not loud throughout`);
    // The first frame is already loud: the clip is not late by even one frame.
    assert.ok((loudness[scene.first_frame] ?? 0) > LOUD, `scene ${scene.id} starts late`);
    // AAC smears a sound by up to 1024 samples (21 ms), so the frame next to the clip is not judged.
    const tail = loudness.slice(scene.first_frame + audioFrames + 2, scene.first_frame + scene.frame_count - 1);
    assert.ok(tail.length >= 3 && Math.max(...tail) < SILENT, `scene ${scene.id}'s tail is not silent: ${tail.join(', ')}`);
  }
});

test('a 440 Hz clip on one scene is loud there and the other scenes are silent', async () => {
  const folder = join(scratch, 'one-tone');
  await cp(job, folder, { recursive: true });
  const manifest = await compileMarkerJob(folder, PLAIN, new Map([['scn_02', await writeToneClip(folder, 'voice/tone.wav', 440, 1500)]]));
  const result = await exportVideo(request(folder, manifest));
  assert.ok(result.status === 'exported', JSON.stringify(result));
  const loudness = await loudnessByFrame(result.videoPath);
  assert.equal(loudness.length, manifest.total_frames);
  const second = manifest.scenes[1];
  const third = manifest.scenes[2];
  assert.ok(second !== undefined && third !== undefined);
  assert.ok(Math.min(...loudness.slice(second.first_frame, second.first_frame + 45)) > LOUD);
  assert.ok(Math.max(...loudness.slice(0, second.first_frame - 1)) < SILENT);
  assert.ok(Math.max(...loudness.slice(third.first_frame)) < SILENT);
});

test('a clip that is missing, or a symlink out of the job folder, is refused', async () => {
  const folder = join(scratch, 'bad-clip');
  await cp(job, folder, { recursive: true });
  await rm(join(folder, 'voice/scn_02.wav'));
  assert.deepStrictEqual(await exportVideo(request(folder, threeClips)), {
    status: 'failed',
    code: 'audio_missing',
    message: 'The audio "voice/scn_02.wav" for scene "scn_02" is missing from the job folder. No video was written.',
  });
  await symlink(join(job, 'voice/scn_02.wav'), join(folder, 'voice/scn_02.wav'));
  assert.deepStrictEqual(await exportVideo(request(folder, threeClips)), {
    status: 'failed',
    code: 'audio_outside_job_folder',
    message: 'The audio "voice/scn_02.wav" for scene "scn_02" leads outside the job folder; refusing to read it. No video was written.',
  });
});
