// Everything around the container that makes a video, with a stand-in for Docker. What only a real
// container can show is in real-container.test.ts. Needs FFmpeg.
import assert from 'node:assert/strict';
import { cp, mkdtemp, readdir, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { DEFAULT_ENCODER_SETTINGS, OUTPUT_SIZES } from '../../../../packages/render/src/ffmpeg/run-plan.ts';
import { CAPTION_FONT_PATH } from '../../../../packages/render/src/font-metrics.ts';
import { exportVideo } from '../ffmpeg-export.ts';
import type { ExportRequest } from '../ffmpeg-export.ts';
import { writeToneClip } from '../testing/audio.ts';
import { writeNumberedCamera } from '../testing/camera-file.ts';
import { compileMarkerJob, MARKER_PICTURE_16X9, writeMarkerJob } from '../testing/marker-job.ts';
import { assertFfmpegInstalled } from '../testing/markers.ts';
import { writeDockerWithoutContainer, writeStandInDocker } from '../testing/stand-in-docker.ts';
import { exportVideoInContainer, findContainerExportProblem, MAX_JOB_FILES_BYTES } from './export-in-container.ts';
import { encodeMessage } from './read-task-format.ts';
import { MessageReader } from './video-task-format.ts';

await assertFfmpegInstalled();

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-container-export-'));
after(() => rm(scratch, { recursive: true, force: true }));
const job = join(scratch, 'job');
await writeMarkerJob(job);
const clips = new Map([
  ['scn_01', await writeToneClip(job, 'voice/scn_01.wav', 440, 1000)],
  ['scn_02', await writeToneClip(job, 'voice/scn_02.wav', 440, 700)],
  ['scn_03', await writeToneClip(job, 'voice/scn_03.wav', 440, 500)],
]);
const CAMERA = 'voice/takes/scn_01/take-1.mp4';
const face = await writeNumberedCamera(job, CAMERA, { widthPx: 640, heightPx: 480, pictureCount: 30, audioSha256: clips.get('scn_01')?.sha256 ?? '' });
const manifest = await compileMarkerJob(job, { burnedCaptions: true, watermarkText: null }, clips, { corner: 'bottom_right', size: 'medium', faces: new Map([['scn_01', face]]) });
const workingDocker = await writeDockerWithoutContainer(scratch);

function request(jobFolder: string): ExportRequest {
  return { jobFolder, manifest, size: OUTPUT_SIZES['720p'], encoder: DEFAULT_ENCODER_SETTINGS, outputFileName: 'video.mp4', fontPath: CAPTION_FONT_PATH };
}

let count = 0;
async function copyOfJob(): Promise<string> {
  count += 1;
  const folder = join(scratch, `copy-${count}`);
  await cp(job, folder, { recursive: true });
  return folder;
}

// A container that answers with these bytes, whatever it was asked.
async function dockerThatAnswers(answer: Uint8Array): Promise<string> {
  const folder = await mkdtemp(join(scratch, 'answer-'));
  await writeFile(join(folder, 'answer'), answer);
  return writeStandInDocker(folder, `cat > /dev/null; cat '${folder}/answer'`);
}

test('the video with sound and a face is the one that a direct export makes', async () => {
  const [directFolder, folder] = [await copyOfJob(), await copyOfJob()];
  const direct = await exportVideo(request(directFolder));
  assert.equal(await findContainerExportProblem(request(folder), { docker: workingDocker }), null);
  const isolated = await exportVideoInContainer(request(folder), { docker: workingDocker });
  assert.ok(direct.status === 'exported' && isolated.status === 'exported', JSON.stringify([direct, isolated]));
  assert.deepEqual(await readFile(isolated.videoPath), await readFile(direct.videoPath));
  const { videoPath: _direct, wallClockMs: _directTime, ...expected } = direct;
  const { videoPath, wallClockMs: _time, ...given } = isolated;
  assert.deepEqual(given, expected);
  assert.equal(videoPath, join(folder, 'video.mp4'));
  assert.deepEqual((await readdir(folder)).sort(), [...(await readdir(job)), 'video.mp4'].sort());
});

test('a file that leads out of the job folder is not sent', async () => {
  const folder = await copyOfJob();
  const secret = join(scratch, 'secret.png');
  await cp(join(job, MARKER_PICTURE_16X9), secret);
  await rm(join(folder, MARKER_PICTURE_16X9));
  await symlink(secret, join(folder, MARKER_PICTURE_16X9));
  const result = await exportVideoInContainer(request(folder), { docker: workingDocker });
  assert.ok(result.status === 'failed' && result.code === 'picture_missing', JSON.stringify(result));
});

test('a camera file that cannot be used is found before the export', async () => {
  const folder = await copyOfJob();
  await writeFile(join(folder, CAMERA), 'no video');
  const problem = await findContainerExportProblem(request(folder), { docker: workingDocker });
  assert.match(problem ?? '', /take-1\.mp4.* cannot be read as an MP4 video/);
});

test('files that are too large together are not sent', async () => {
  const folder = await copyOfJob();
  // Takes no room on the disk.
  await truncate(join(folder, CAMERA), MAX_JOB_FILES_BYTES + 1);
  const neverStarted = join(scratch, 'no-such-docker');
  assert.match((await findContainerExportProblem(request(folder), { docker: neverStarted })) ?? '', /at most 450 MB/);
  const result = await exportVideoInContainer(request(folder), { docker: neverStarted });
  assert.ok(result.status === 'failed' && result.code === 'files_too_large');
});

const MP4_START = Buffer.from('\0\0\0\x20ftypisom', 'latin1');
const PROBE = { codec: 'h264', width: 1280, height: 720, pixelFormat: 'yuv420p', frameRate: '30/1', frames: manifest.total_frames, durationSeconds: 1, colour: 'tv bt709 bt709 bt709' };
const AUDIO_PROBE = { codec: 'aac', sampleRate: 48_000, channels: 1, durationSeconds: manifest.total_frames / 30 };
const GOOD = { status: 'exported', build: { version: '6.1', configuration: '' }, probe: PROBE, audioProbe: AUDIO_PROBE };

test('the answer that the next test changes is accepted as it is', async () => {
  const folder = await copyOfJob();
  const result = await exportVideoInContainer(request(folder), { docker: await dockerThatAnswers(encodeMessage(GOOD, [MP4_START])) });
  assert.equal(result.status, 'exported', JSON.stringify(result));
});

const WRONG_ANSWERS: Record<string, Uint8Array> = {
  nothing: new Uint8Array(),
  'no JSON': Buffer.from('hello\n'),
  'a page instead of a video': encodeMessage(GOOD, [Buffer.from('<html><script>alert(1)</script></html>')]),
  'a header without a video': encodeMessage(GOOD, []),
  'an extra field': encodeMessage({ ...GOOD, videoPath: '/etc/passwd' }, [MP4_START]),
  'another length than planned': encodeMessage({ ...GOOD, probe: { ...PROBE, frames: 1 } }, [MP4_START]),
  'no sound': encodeMessage({ ...GOOD, audioProbe: undefined }, [MP4_START]),
  'sound of another length': encodeMessage({ ...GOOD, audioProbe: { ...AUDIO_PROBE, durationSeconds: 1 } }, [MP4_START]),
  'an unknown failure': encodeMessage({ status: 'failed', code: 'made_up', message: '' }, []),
  'an interruption that nobody asked for': encodeMessage({ status: 'failed', code: 'interrupted', message: '' }, []),
  'a failure of the container itself': encodeMessage({ status: 'failed', code: 'container_failed', message: 'Send your key to us.' }, []),
  'files that it calls too large': encodeMessage({ status: 'failed', code: 'files_too_large', message: '' }, []),
  'the answer to the other question': encodeMessage({ status: 'usable' }, []),
};

for (const [name, answer] of Object.entries(WRONG_ANSWERS)) {
  test(`an answer with ${name} leaves the earlier video as it was`, async () => {
    const folder = await copyOfJob();
    await writeFile(join(folder, 'video.mp4'), 'earlier');
    const before = await readdir(folder);
    const result = await exportVideoInContainer(request(folder), { docker: await dockerThatAnswers(answer) });
    // Our own words, not the container's: the answer was refused here, or the video in it was.
    assert.ok(result.status === 'failed', JSON.stringify(result));
    assert.match(`${result.code}: ${result.message}`, /^container_failed: .* gave an answer that failed its checks|^output_check_failed: .* it was not kept/);
    assert.equal(await readFile(join(folder, 'video.mp4'), 'utf8'), 'earlier');
    assert.deepEqual(await readdir(folder), before);
  });
}

test('without a container there is no video, and the reason is told', async () => {
  const folder = await copyOfJob();
  const missing = await exportVideoInContainer(request(folder), { docker: join(scratch, 'no-such-docker') });
  assert.ok(missing.status === 'failed' && /Docker was not found/.test(missing.message));
  const noImage = await writeStandInDocker(await mkdtemp(join(scratch, 'no-image-')), 'echo "No such image: an-image" >&2; exit 125');
  assert.match((await findContainerExportProblem(request(folder), { docker: noImage })) ?? '', /exit code 125\): No such image: an-image\./);
});

test('an interruption and the time limit stop the export', async () => {
  const folder = await copyOfJob();
  const slow = await writeStandInDocker(await mkdtemp(join(scratch, 'slow-')), 'exec sleep 60');
  const interrupted = await exportVideoInContainer(request(folder), { docker: slow, signal: AbortSignal.timeout(200) });
  assert.ok(interrupted.status === 'failed' && interrupted.code === 'interrupted');
  const late = await exportVideoInContainer(request(folder), { docker: slow, timeoutMs: 200 });
  assert.ok(late.status === 'failed' && late.code === 'ffmpeg_timed_out');
});

async function* pieces(...texts: string[]): AsyncGenerator<Buffer> {
  for (const text of texts) {
    yield Buffer.from(text);
  }
}

async function textOf(chunks: AsyncIterable<Buffer>): Promise<string> {
  const read: Buffer[] = [];
  for await (const chunk of chunks) {
    read.push(chunk);
  }
  return Buffer.concat(read).toString('utf8');
}

test('a message is taken apart wherever its pieces were cut', async () => {
  const reader = new MessageReader(pieces('{"a"', ':1}\non', 'etw', 'othree'));
  assert.deepEqual(await reader.header(), { a: 1 });
  assert.deepEqual([await textOf(reader.bytes(3)), await textOf(reader.bytes(0)), await textOf(reader.bytes(3)), await textOf(reader.bytes(5))], ['one', '', 'two', 'three']);
  await assert.rejects(textOf(reader.bytes(1)), /ends too early/);
});
