// From one camera recording: a WAV and an MP4 that start together and stay together.
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { after, test } from 'node:test';
import { sampleRenderManifest } from '../../../../packages/contracts/src/testing/sample-render-manifest.ts';
import { findPresenterProblem } from '../ffmpeg-export.ts';
import { runNativeProgram } from '../native-program.ts';
import { loudnessByFrame, runTestFfmpeg } from '../testing/audio.ts';
import { brightnessByPicture, changesOf, middleColour, writeCameraRecording, writeFlatColour } from '../testing/camera-recording.ts';
import type { CameraRecordingOptions } from '../testing/camera-recording.ts';
import { writeFakeFfmpeg } from '../testing/fake-ffmpeg.ts';
import { cameraSize, convertCameraPicture, longestStillMs } from './camera-conversion.ts';
import type { ConvertedPicture } from './camera-conversion.ts';
import { convertRecording } from './take-conversion.ts';
import type { RecordingDemuxer } from './take-conversion.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-camera-'));
after(() => rm(scratch, { recursive: true, force: true }));
const tools = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' };

let fileCount = 0;
const newPath = (): string => join(scratch, `file-${(fileCount += 1)}`);

async function camera(options: CameraRecordingOptions = {}): Promise<string> {
  const path = newPath();
  await writeCameraRecording(path, options);
  return path;
}

async function convertBoth(recordingPath: string, demuxer: RecordingDemuxer = 'matroska') {
  const wavPath = newPath();
  const mp4Path = newPath();
  const sound = await convertRecording('scn_01', recordingPath, demuxer, wavPath, tools, { hasPicture: true });
  assert.ok('durationMs' in sound, JSON.stringify(sound));
  const picture = await convertCameraPicture(recordingPath, demuxer, mp4Path, sound.durationMs, tools);
  return { wavPath, mp4Path, durationMs: sound.durationMs, picture };
}

function assertConverted(picture: ConvertedPicture): asserts picture is Extract<ConvertedPicture, { pictureCount: number }> {
  assert.ok('pictureCount' in picture, JSON.stringify(picture));
}

async function streamOf(path: string): Promise<Record<string, unknown>> {
  const entries = 'stream=codec_name,pix_fmt,width,height,r_frame_rate,start_time,nb_frames,color_range,color_space,color_transfer,color_primaries';
  const run = await runNativeProgram('ffprobe', ['-v', 'error', '-show_entries', entries, '-of', 'json', path], { timeoutMs: 10_000 });
  assert.ok(run.outcome === 'finished');
  const { streams } = JSON.parse(run.stdout);
  assert.equal(streams.length, 1);
  return streams[0];
}

test('sound and picture stay together, whatever the times in the recording', async () => {
  // When white and the tone start and end, in frames of 1/30 s.
  const cases: [string, CameraRecordingOptions, { sound: number[]; picture: number[] }][] = [
    ['together', {}, { sound: [30, 45, 75, 90], picture: [30, 45, 75, 90] }],
    ['the picture starts later', { pictureDelaySeconds: 0.5 }, { sound: [30, 45, 75, 90], picture: [45, 60, 90, 105] }],
    ['the sound starts later', { soundDelaySeconds: 0.5 }, { sound: [45, 60, 90, 105], picture: [30, 45, 75, 90] }],
    ['uneven pictures', { unevenPictures: true }, { sound: [30, 45, 75, 90], picture: [30, 45, 75, 90] }],
    // The tone stops for the pause, and the last picture before it, a white one, is held.
    ['a pause', { jump: { seconds: 2, streams: 'both' } }, { sound: [30, 36, 96, 105, 135, 150], picture: [30, 105, 135, 150] }],
    ['a pause of the sound', { jump: { seconds: 0.5, streams: 'sound' } }, { sound: [30, 36, 51, 60, 90, 105], picture: [30, 45, 75, 90] }],
  ];
  for (const [name, options, expected] of cases) {
    const { wavPath, mp4Path, durationMs, picture } = await convertBoth(await camera(options));
    assertConverted(picture);
    const found = { sound: changesOf(await loudnessByFrame(wavPath), 0.1), picture: changesOf(await brightnessByPicture(mp4Path), 128) };
    for (const kind of ['sound', 'picture'] as const) {
      const isClose = found[kind].length === expected[kind].length && found[kind].every((frame, index) => Math.abs(frame - (expected[kind][index] ?? 0)) <= 1);
      assert.ok(isClose, `${name}, ${kind}: ${found[kind]} and not ${expected[kind]}`);
    }
    assert.ok(Math.abs(picture.pictureCount / 30 - durationMs / 1000) <= 1 / 30, `${name}: ${picture.pictureCount} pictures for ${durationMs} ms`);
    assert.deepEqual([picture.mayBeDamaged, picture.widthPx, picture.heightPx], [false, 320, 240]);
  }
});

test('the MP4 is what the export takes, and says its colours', async () => {
  const { mp4Path, picture } = await convertBoth(await camera());
  assertConverted(picture);
  assert.deepEqual(await streamOf(mp4Path), {
    codec_name: 'h264', pix_fmt: 'yuv420p', width: 320, height: 240, r_frame_rate: '30/1', start_time: '0.000000', nb_frames: String(picture.pictureCount),
    color_range: 'tv', color_space: 'bt709', color_transfer: 'bt709', color_primaries: 'bt709',
  });
});

test('a colour stays the same colour, whatever rule the recording says it is stored by', async () => {
  const red = [200, 60, 40];
  // Without tags the SD rule holds, as browsers mean it.
  const recordings: [Parameters<typeof writeFlatColour>[2], 'bt709' | 'smpte170m', 'tv' | 'pc', boolean][] = [
    ['libvpx', 'smpte170m', 'tv', false],
    ['libvpx', 'smpte170m', 'pc', true],
    ['libvpx', 'bt709', 'pc', true],
    ['libvpx-vp9', 'bt709', 'pc', true],
    ['libx264', 'smpte170m', 'tv', true],
    ['libx264', 'bt709', 'pc', true],
  ];
  for (const [codec, rule, range, saysSo] of recordings) {
    const recording = newPath();
    await writeFlatColour(recording, '0xC83C28', codec, rule, range, saysSo);
    const mp4Path = newPath();
    assertConverted(await convertCameraPicture(recording, codec === 'libx264' ? 'mov' : 'matroska', mp4Path, 1000, tools));
    const found = await middleColour(mp4Path);
    const isClose = found.length === 3 && found.every((level, index) => Math.abs(level - (red[index] ?? 0)) <= 4);
    assert.ok(isClose, `${codec}, ${rule}, ${range}, ${saysSo ? 'tagged' : 'not tagged'}: ${found}`);
  }
});

test('there is a key picture every half second, so that a page finds any picture soon', async () => {
  const { mp4Path } = await convertBoth(await camera());
  const run = await runNativeProgram('ffprobe', ['-v', 'error', '-show_entries', 'packet=flags', '-of', 'csv=p=0', mp4Path], { timeoutMs: 10_000 });
  assert.ok(run.outcome === 'finished');
  const keyPictures = run.stdout.trim().split('\n').flatMap((flags, index) => (flags.startsWith('K') ? [index] : []));
  assert.equal(keyPictures[0], 0);
  const steps = keyPictures.slice(1).map((picture, index) => picture - (keyPictures[index] ?? 0));
  assert.ok(steps.length >= 7 && steps.every((step) => step <= 15), keyPictures.join());
});

// `render` refuses a camera file with an uneven rate or another number of pictures than the
// manifest says. What this module makes must pass, whatever its length.
test('render takes the MP4 of a very short and of a very long recording', async () => {
  const recording = await camera({ unevenPictures: true });
  const lengths: [durationMs: number, pictureCount: number][] = [[20, 1], [34, 2], [2033, 61], [118_000, 3540], [120_000, 3600]];
  for (const [durationMs, expectedCount] of lengths) {
    const mp4Path = newPath();
    const picture = await convertCameraPicture(recording, 'matroska', mp4Path, durationMs, tools);
    assertConverted(picture);
    assert.equal(picture.pictureCount, expectedCount);
    const manifest = sampleRenderManifest();
    const [scene] = manifest.scenes;
    assert.ok(scene !== undefined);
    const wholeSquare = { x: 0, y: 0, w: 1, h: 1 };
    const { widthPx, heightPx } = picture;
    // The length as the script editor writes it in presenter.json, and the length of the sound.
    const exactMs = Math.round((picture.pictureCount * 1000) / 30);
    for (const duration_ms of [exactMs, durationMs]) {
      scene.presenter = { path: basename(mp4Path), sha256: 'a'.repeat(64), duration_ms, width_px: widthPx, height_px: heightPx, crop: wholeSquare, rect: wholeSquare };
      assert.equal(await findPresenterProblem(scratch, manifest), null, `${durationMs} ms, said to be ${duration_ms}`);
    }
  }
});

test('a size is made even and smaller, and never larger', () => {
  const cases: [number, number, number, number][] = [
    [1280, 720, 1280, 720], [1920, 1080, 1280, 720], [3840, 2160, 1280, 720], [640, 480, 640, 480],
    [1600, 1200, 960, 720], [1080, 1920, 404, 720], [321, 241, 320, 240], [4000, 3, 1280, 2],
  ];
  for (const [width, height, expectedWidth, expectedHeight] of cases) {
    assert.deepEqual(cameraSize(width, height), { widthPx: expectedWidth, heightPx: expectedHeight }, `${width} x ${height}`);
  }
});

test('a picture that is stored turned comes out upright, and an odd size is made even', async () => {
  // The upper half is white. Stored turned by 90 degrees either way, or on its head.
  const upright = "nullsrc=s=241x321:r=30:d=1,format=yuv444p,geq=lum='if(lt(Y,H/2),235,16)':cb=128:cr=128";
  const turns: [string, string][] = [['null', '0'], ['transpose=clock', '90'], ['transpose=cclock', '-90'], ['hflip,vflip', '180']];
  for (const [turned, rotation] of turns) {
    const stored = newPath();
    await runTestFfmpeg(['-f', 'lavfi', '-i', upright, '-f', 'lavfi', '-i', 'sine=duration=1', '-vf', turned, '-c:v', 'libx264', '-c:a', 'aac', '-f', 'mp4', `file:${stored}`]);
    const tagged = newPath();
    await runTestFfmpeg(['-display_rotation', rotation, '-i', `file:${stored}`, '-c', 'copy', '-f', 'mp4', `file:${tagged}`]);
    const { mp4Path, picture } = await convertBoth(tagged, 'mov');
    assertConverted(picture);
    assert.deepEqual([picture.widthPx, picture.heightPx], [240, 320], `turned by ${rotation}`);
    const [upper] = await brightnessByPicture(mp4Path, 'crop=iw:ih/3:0:0');
    const [lower] = await brightnessByPicture(mp4Path, 'crop=iw:ih/3:0:ih*2/3');
    assert.ok((upper ?? 0) > 200 && (lower ?? 255) < 50, `turned by ${rotation}: ${upper} over ${lower}`);
  }
});

test('a picture that changes its size on the way stays in step', async () => {
  const parts = [newPath(), newPath()];
  await runTestFfmpeg(['-f', 'lavfi', '-i', 'color=black:s=320x240:r=30:d=1', '-c:v', 'libvpx', '-f', 'webm', `file:${parts[0]}`]);
  await runTestFfmpeg(['-f', 'lavfi', '-i', 'color=white:s=640x480:r=30:d=1', '-c:v', 'libvpx', '-f', 'webm', `file:${parts[1]}`]);
  const recording = newPath();
  // The two files one after the other, as one stream.
  const listPath = newPath();
  await writeFile(listPath, parts.map((part) => `file '${part}'\n`).join(''));
  await runTestFfmpeg(['-f', 'concat', '-safe', '0', '-i', `file:${listPath}`, '-c', 'copy', '-f', 'webm', `file:${recording}`]);
  const mp4Path = newPath();
  assertConverted(await convertCameraPicture(recording, 'matroska', mp4Path, 2000, tools));
  const [change, ...others] = changesOf(await brightnessByPicture(mp4Path), 128);
  assert.ok(Math.abs((change ?? 0) - 30) <= 1 && others.length === 0, `${change}, ${others}`);
});

test('times that jump by hours are refused as too long, and do not fill the memory', async () => {
  const recording = await camera({ jump: { seconds: 36_000, streams: 'both' } });
  const sound = await convertRecording('scn_01', recording, 'matroska', newPath(), tools, { hasPicture: true });
  assert.match('problem' in sound ? sound.problem : '', /lasts more than 120 seconds/);
  const picture = await convertCameraPicture(recording, 'matroska', newPath(), 2000, tools);
  assertConverted(picture);
  assert.equal(picture.pictureCount, 60);
});

test('it says how long the picture stands still because the recording has none for that time', async () => {
  // The picture is 4 seconds long in each; the sound is longer or shorter than that.
  const cases: [string, CameraRecordingOptions, number, number][] = [
    ['all there', {}, 4000, 33],
    ['it stops early', {}, 7000, 3033],
    ['it starts late', { pictureDelaySeconds: 2 }, 4000, 2000],
    ['it comes after the sound has ended', { pictureDelaySeconds: 6 }, 4000, 4000],
    ['it has a hole', { jump: { seconds: 3, streams: 'both' } }, 7000, 3033],
  ];
  for (const [name, options, durationMs, expected] of cases) {
    const found = await longestStillMs(await camera(options), 'matroska', durationMs, tools.ffprobe);
    assert.ok(found !== null && Math.abs(found - expected) <= 40, `${name}: ${found} and not ${expected}`);
  }
  assert.equal(await longestStillMs(join(scratch, 'none'), 'matroska', 1000, tools.ffprobe), null);
});

test('a recording without a picture that can be read says so; when FFmpeg fails, the recording is not blamed', async () => {
  const good = await camera();
  const noisy = newPath();
  await runTestFfmpeg(['-i', `file:${good}`, '-c', 'copy', '-bsf:v', 'noise=amount=1', '-f', 'webm', `file:${noisy}`]);
  const soundOnly = newPath();
  await runTestFfmpeg(['-i', `file:${good}`, '-c', 'copy', '-vn', '-f', 'webm', `file:${soundOnly}`]);
  const otherCodec = newPath();
  await runTestFfmpeg(['-i', `file:${good}`, '-c:v', 'mjpeg', '-c:a', 'copy', '-f', 'matroska', `file:${otherCodec}`]);
  const huge = newPath();
  await runTestFfmpeg(['-f', 'lavfi', '-i', 'color=s=8192x4320:r=1:d=1', '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-f', 'webm', `file:${huge}`]);
  for (const recording of [noisy, soundOnly, otherCodec, huge]) {
    assert.deepEqual(await convertCameraPicture(recording, 'matroska', newPath(), 1000, tools), { noPicture: true });
  }

  const cases: [string, RegExp][] = [
    ["echo 'No space left on device' >&2; exit 228", /^The disk is full/],
    ['echo "Unknown encoder" >&2; exit 8', /^FFmpeg could not convert the picture/],
    ['exec sleep 60', /^FFmpeg did not finish/],
  ];
  for (const [body, expected] of cases) {
    const failed = await convertCameraPicture(good, 'matroska', newPath(), 1000, { ...tools, ffmpeg: await writeFakeFfmpeg(body) }, 1_000);
    assert.ok('problem' in failed, `${expected}`);
    assert.match(failed.problem, expected);
    assert.match(failed.problem, /nothing was saved.*recording itself may be fine/);
  }
});

test('a picture that breaks off is kept with its last picture held, and said to be damaged', async () => {
  const good = await camera();
  const broken = newPath();
  // Some of the packets only.
  await runTestFfmpeg(['-i', `file:${good}`, '-c', 'copy', '-bsf:v', "noise=amount='if(between(n,40,50),1,0)'", '-f', 'webm', `file:${broken}`]);
  const mp4Path = newPath();
  const picture = await convertCameraPicture(broken, 'matroska', mp4Path, 4000, tools);
  assertConverted(picture);
  assert.deepEqual([picture.pictureCount, picture.mayBeDamaged], [120, true]);
  assert.ok((await stat(mp4Path)).size > 0);
});
