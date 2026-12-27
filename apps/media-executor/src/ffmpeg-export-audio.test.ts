// Real exports with an audio track, at 720p. Needs FFmpeg.
import assert from 'node:assert/strict';
import { cp, mkdtemp, readdir, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import type { RenderManifest } from '../../../packages/contracts/src/render-manifest.ts';
import { audioChains, clipInputArgs } from '../../../packages/render/src/ffmpeg/audio-steps.ts';
import type { AudioPlan } from '../../../packages/render/src/ffmpeg/audio-steps.ts';
import { DEFAULT_ENCODER_SETTINGS, OUTPUT_SIZES } from '../../../packages/render/src/ffmpeg/run-plan.ts';
import { CAPTION_FONT_PATH } from '../../../packages/render/src/font-metrics.ts';
import { frameAt } from '../../../packages/render/src/frame-at.ts';
import { exportVideo } from './ffmpeg-export.ts';
import type { ExportRequest } from './ffmpeg-export.ts';
import { checkFfmpeg } from './ffmpeg-tools.ts';
import { loudnessByFrame, runTestFfmpeg, writeToneClip } from './testing/audio.ts';
import { writeFakeFfmpeg } from './testing/fake-ffmpeg.ts';
import { compileMarkerJob, writeMarkerJob } from './testing/marker-job.ts';
import { assertFfmpegInstalled, decodeGrayFrames, markerEdgeError } from './testing/markers.ts';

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

test('the video has an AAC track as long as the picture', () => {
  assert.ok(spoken.status === 'exported', JSON.stringify(spoken));
  // ceil(2337 * 30 / 1000) + 6 = 77, 54 + 6 = 60, 34 + 6 = 40.
  assert.deepStrictEqual(threeClips.scenes.map((scene) => scene.frame_count), [77, 60, 40]);
  assert.equal(spoken.probe.frames, 177);
  assert.equal(spoken.audioProbe?.codec, 'aac');
  assert.equal(spoken.audioProbe?.sampleRate, 48_000);
  assert.equal(spoken.audioProbe?.channels, 1);
  assert.ok(Math.abs((spoken.audioProbe?.durationSeconds ?? 0) - 177 / 30) <= 1 / 30);
});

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

test('the markers are where frameAt says, within 2 pixels, on both sides of every scene start', async () => {
  assert.ok(spoken.status === 'exported');
  const frames = await decodeGrayFrames(spoken.videoPath, SIZE.width, SIZE.height, 1);
  assert.equal(frames.size, 177);
  const nearStarts = threeClips.scenes.flatMap((scene) => [scene.first_frame - 1, scene.first_frame]).filter((frame) => frame >= 0);
  const everyTenth = Array.from({ length: 18 }, (_, index) => index * 10);
  for (const frameNumber of new Set([...nearStarts, ...everyTenth])) {
    const view = frameAt(threeClips, frameNumber);
    const picture = { width: view.picture!.width_px, height: view.picture!.height_px };
    const measured = markerEdgeError(frames.get(frameNumber) as Uint8Array, SIZE.width, SIZE.height, view, picture);
    assert.ok(measured.markersMeasured >= 1, `frame ${frameNumber}: no marker measured`);
    assert.ok(measured.maxErrorPx <= 2, `frame ${frameNumber}: edge error ${measured.maxErrorPx} px`);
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

test('MP3, M4A and AIFF clips are read, stereo included', async () => {
  const folder = join(scratch, 'formats');
  await cp(job, folder, { recursive: true });
  const formatClips = new Map(clips);
  const targets = [['scn_01', 'voice/a.mp3'], ['scn_02', 'voice/b.m4a'], ['scn_03', 'voice/c.aiff']] as const;
  for (const [sceneId, path] of targets) {
    const source = clips.get(sceneId);
    assert.ok(source !== undefined);
    await runTestFfmpeg(['-i', `file:${join(folder, source.path)}`, '-ac', '2', '-ar', '44100', `file:${join(folder, path)}`]);
    formatClips.set(sceneId, { ...source, path });
  }
  const manifest = await compileMarkerJob(folder, PLAIN, formatClips);
  const result = await exportVideo(request(folder, manifest));
  assert.ok(result.status === 'exported', JSON.stringify(result));
  const loudness = await loudnessByFrame(result.videoPath);
  for (const scene of manifest.scenes) {
    assert.ok(Math.min(...loudness.slice(scene.first_frame + 1, scene.first_frame + 30)) > LOUD, scene.id);
  }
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

test('a video whose audio is missing, of another length or in stereo is not kept', async () => {
  const folder = join(scratch, 'bad-output');
  await cp(job, folder, { recursive: true });
  await rm(join(folder, 'video.mp4'), { force: true });
  const good = join(job, 'video.mp4');
  const silent = join(scratch, 'silent.mp4');
  const short = join(scratch, 'short.mp4');
  await runTestFfmpeg(['-i', `file:${good}`, '-an', '-c', 'copy', `file:${silent}`]);
  await runTestFfmpeg(['-i', `file:${good}`, '-c:v', 'copy', '-af', 'atrim=end=5', `file:${short}`]);
  // Two frames short: more than the one frame allowed, less than anyone would hear.
  const twoFramesShort = join(scratch, 'two-frames-short.mp4');
  await runTestFfmpeg(['-i', `file:${good}`, '-c:v', 'copy', '-af', `atrim=end_sample=${175 * 1600}`, `file:${twoFramesShort}`]);
  const stereo = join(scratch, 'stereo.mp4');
  await runTestFfmpeg(['-i', `file:${good}`, '-c:v', 'copy', '-ac', '2', '-af', `atrim=end_sample=${177 * 1600}`, `file:${stereo}`]);
  const expected = [
    [twoFramesShort, /^The exported video has 5\.8\d s of audio, where the manifest asks for 5\.90 s of audio, so it was not kept\.$/],
    [stereo, /^The exported video has 2 audio channel\(s\), where the manifest asks for 1 audio channel\(s\), so it was not kept\.$/],
    [silent, /^The exported video could not be checked \(the file has no audio stream\), so it was not kept\.$/],
    [short, /^The exported video has 5\.\d\d s of audio, where the manifest asks for 5\.90 s of audio, so it was not kept\.$/],
  ] as const;
  for (const [file, message] of expected) {
    const fake = await writeFakeFfmpeg(`cp '${file}' "$last"`);
    const result = await exportVideo(request(folder, threeClips), { tools: { ffmpeg: fake } });
    await rm(dirname(fake), { recursive: true, force: true });
    assert.ok(result.status === 'failed' && result.code === 'output_check_failed', JSON.stringify(result));
    assert.match(result.message, message);
  }
  assert.ok(!(await readdir(folder)).includes('video.mp4'));
});

test('an FFmpeg without the AAC encoder is refused only for a video with audio', async () => {
  const checks = 'case "$*" in *-encoders*) echo " V....D libx264 x"; exit 0 ;; *) exec "$REAL" "$@" ;; esac';
  const fake = await writeFakeFfmpeg('exit 99', checks);
  const tools = { ffmpeg: fake, ffprobe: 'ffprobe' };
  const withoutAudio = await checkFfmpeg(tools, 'libx264');
  const withAudio = await checkFfmpeg(tools, 'libx264', { withAudio: true });
  await rm(dirname(fake), { recursive: true, force: true });
  assert.equal(withoutAudio.status, 'ready');
  assert.ok(withAudio.status === 'failed' && withAudio.code === 'encoder_missing' && withAudio.message.includes('no aac encoder'), JSON.stringify(withAudio));
});

// The largest sample (1 is full scale) of one clip after the export's own audio filters. The
// output keeps values over 1, which an MP4 would cut off.
async function peakAfterMixing(clipPath: string): Promise<number> {
  const audio: AudioPlan = { sampleRate: 48_000, channels: 1, bitrateKbps: 192, clips: [{ path: clipPath, demuxer: 'wav' }], scenes: [{ samples: 48_000, clipIndex: 0 }] };
  const output = join(scratch, 'mixed.f32');
  const graph = audioChains(audio, 0).join(';');
  await runTestFfmpeg(['-y', ...clipInputArgs(audio, [clipPath]), '-filter_complex', graph, '-map', '[audio]', '-f', 'f32le', `file:${output}`]);
  const raw = await readFile(output);
  let peak = 0;
  for (let offset = 0; offset < raw.length; offset += 4) {
    peak = Math.max(peak, Math.abs(raw.readFloatLE(offset)));
  }
  return peak;
}

test('a stereo recording is as loud as the same recording in mono, and is not cut off', async () => {
  const mono = join(scratch, 'loud-mono.wav');
  const stereo = join(scratch, 'loud-stereo.wav');
  // 0.9 of full scale: 3 dB more would be 1.27, which distorts.
  await runTestFfmpeg(['-f', 'lavfi', '-i', 'aevalsrc=0.9*sin(2*PI*440*t):s=48000:d=1', '-c:a', 'pcm_s16le', `file:${mono}`]);
  await runTestFfmpeg(['-i', `file:${mono}`, '-af', 'pan=stereo|c0=c0|c1=c0', '-c:a', 'pcm_s16le', `file:${stereo}`]);
  const monoPeak = await peakAfterMixing(mono);
  const stereoPeak = await peakAfterMixing(stereo);
  assert.ok(Math.abs(monoPeak - 0.9) < 0.01, String(monoPeak));
  assert.ok(Math.abs(stereoPeak - monoPeak) < 0.01, `stereo ${stereoPeak}, mono ${monoPeak}`);
});
