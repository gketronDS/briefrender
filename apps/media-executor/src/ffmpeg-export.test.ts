// Real exports of a small marker job at 720p, with and without burned-in captions, and the
// ways an export can fail. Needs FFmpeg; says so plainly when it is absent (D21).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import type { RenderManifest } from '../../../packages/contracts/src/render-manifest.ts';
import { DEFAULT_ENCODER_SETTINGS, OUTPUT_SIZES } from '../../../packages/render/src/ffmpeg/run-plan.ts';
import { CAPTION_FONT_PATH, CAPTION_METRICS_PATH } from '../../../packages/render/src/font-metrics.ts';
import { frameAt } from '../../../packages/render/src/frame-at.ts';
import { exportTimeoutMs, exportVideo } from './ffmpeg-export.ts';
import type { ExportOptions, ExportRequest, ExportResult } from './ffmpeg-export.ts';
import { runNativeProgram } from './native-program.ts';
import { writeFakeFfmpeg } from './testing/fake-ffmpeg.ts';
import { compileMarkerJob, MARKER_PICTURE_16X9, MARKER_PICTURE_4X3, writeMarkerJob } from './testing/marker-job.ts';
import { assertFfmpegInstalled, decodeGrayFrames, decodeRgbFrame, markerEdgeError, writeColourPicture } from './testing/markers.ts';

await assertFfmpegInstalled();

const SIZE = OUTPUT_SIZES['720p'];
const scratch = await mkdtemp(join(tmpdir(), 'briefrender-export-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

// The marker job is written once; each test that changes it works on its own copy.
const markerJob = join(scratch, 'job');
await writeMarkerJob(markerJob);
const captionedManifest = await compileMarkerJob(markerJob, { burnedCaptions: true, watermarkText: null });
const plainManifest = await compileMarkerJob(markerJob, { burnedCaptions: false, watermarkText: null });

let copyCount = 0;
async function copyOfJob(): Promise<string> {
  copyCount += 1;
  const folder = join(scratch, `copy-${copyCount}`);
  await cp(markerJob, folder, { recursive: true });
  return folder;
}

function request(jobFolder: string, manifest: RenderManifest, outputFileName = 'video.mp4'): ExportRequest {
  return { jobFolder, manifest, size: SIZE, encoder: DEFAULT_ENCODER_SETTINGS, outputFileName, fontPath: CAPTION_FONT_PATH };
}

async function exported(result: ExportResult) {
  assert.ok(result.status === 'exported', JSON.stringify(result));
  return result;
}

// Both real exports, made once and shared by the tests that read them.
const captionedFolder = await copyOfJob();
const captioned = await exported(await exportVideo(request(captionedFolder, captionedManifest)));
const plainFolder = await copyOfJob();
const plain = await exported(await exportVideo(request(plainFolder, plainManifest)));

async function listing(folder: string): Promise<string[]> {
  return (await readdir(folder, { recursive: true })).sort();
}

test('the exported video has the planned frames, size, rate, codec and pixel format', async () => {
  assert.deepStrictEqual(captioned.probe, { codec: 'h264', width: 1280, height: 720, pixelFormat: 'yuv420p', frameRate: '30/1', frames: 240, durationSeconds: 8, colour: 'tv bt709 bt709 bt709' });
  // +faststart: the index (moov) comes before the media data (mdat).
  const bytes = await readFile(captioned.videoPath);
  const moovAt = bytes.indexOf('moov');
  const mdatAt = bytes.indexOf('mdat');
  assert.ok(moovAt > 0 && mdatAt > 0 && moovAt < mdatAt);
});

test('exported frames show the markers where frameAt says, within 2 pixels', async () => {
  const frames = await decodeGrayFrames(plain.videoPath, SIZE.width, SIZE.height, 10);
  assert.equal(frames.size, 24);
  for (const [frameNumber, gray] of frames) {
    const view = frameAt(plainManifest, frameNumber);
    const picture = { width: view.picture.width_px, height: view.picture.height_px };
    const measured = markerEdgeError(gray, SIZE.width, SIZE.height, view, picture);
    assert.ok(measured.markersMeasured >= 1, `frame ${frameNumber}: no marker measured`);
    assert.ok(measured.maxErrorPx <= 2, `frame ${frameNumber}: edge error ${measured.maxErrorPx} px`);
  }
});

// Swaps a picture for one of a single colour, and pins the new file in the manifest.
async function useColourPicture(folder: string, manifest: RenderManifest, path: string, colour: string): Promise<void> {
  for (const scene of manifest.scenes) {
    if (scene.picture.path === path) {
      await writeColourPicture(join(folder, path), scene.picture.width_px, scene.picture.height_px, colour);
      scene.picture.sha256 = createHash('sha256').update(await readFile(join(folder, path))).digest('hex');
    }
  }
}

function assertColour(rgb: Uint8Array, x: number, y: number, expected: [number, number, number], what: string): void {
  const start = (y * SIZE.width + x) * 3;
  const actual = [...rgb.subarray(start, start + 3)];
  // Video keeps fewer steps than RGB and x264 rounds, so a colour can come back 3 off.
  const isClose = expected.every((value, index) => Math.abs(value - (actual[index] ?? -100)) <= 3);
  assert.ok(isClose, `${what}: ${actual.join(',')}, expected ${expected.join(',')}`);
}

test('slide, canvas, caption band and text come back in the colours they were given', async () => {
  const folder = await copyOfJob();
  const manifest = structuredClone(captionedManifest);
  await useColourPicture(folder, manifest, MARKER_PICTURE_16X9, '0x00a050');
  await useColourPicture(folder, manifest, MARKER_PICTURE_4X3, '0xc82832');
  const result = await exported(await exportVideo(request(folder, manifest)));

  // Frame 0: the green 16:9 slide, with the caption on its black band at 75 %.
  const first = await decodeRgbFrame(result.videoPath, 0);
  assertColour(first, 640, 200, [0, 160, 80], 'the green slide');
  const caption = frameAt(manifest, 0).caption;
  assert.ok(caption !== null);
  const bandLeft = Math.round(caption.band.x * SIZE.width);
  const bandMiddle = Math.round((caption.band.y + caption.band.h / 2) * SIZE.height);
  // A quarter of the slide's brightness (that of 0,40,20). It is gray, not dark green: drawbox
  // blends the colour of a yuv420p picture four times (README, known limits).
  assertColour(first, bandLeft + 6, bandMiddle, [30, 30, 30], 'the band over the green slide');
  // The brightest pixel of the caption's area is the inside of a white letter.
  let brightest = 0;
  const areaStart = (bandMiddle - 10) * SIZE.width * 3;
  const areaEnd = (bandMiddle + 10) * SIZE.width * 3;
  for (let index = areaStart; index < areaEnd; index += 3) {
    brightest = Math.max(brightest, Math.min(first[index] ?? 0, first[index + 1] ?? 0, first[index + 2] ?? 0));
  }
  assert.ok(brightest >= 245, `the brightest caption pixel is ${brightest}`);

  // Frame 230: the red 4:3 slide in the middle of the canvas colour (#1a1a2e).
  const last = await decodeRgbFrame(result.videoPath, 230);
  assertColour(last, 640, 360, [200, 40, 50], 'the red slide');
  assertColour(last, 60, 360, [26, 26, 46], 'the canvas');
});

// One scene of 200 camera steps of 3 frames (a still, then a move to the next view), then four
// scenes of a single frame, then one of two frames. If the joined frames were not numbered again
// after `concat`, FFmpeg would drop two frames here; with only two single-frame scenes it dropped
// none, so there are four (measured with FFmpeg 6.1.1).
function manyStepManifest(): RenderManifest {
  const manifest = structuredClone(plainManifest);
  const [first, second, third] = manifest.scenes;
  assert.ok(first !== undefined && second !== undefined && third !== undefined);
  const views = [{ zoom: 1, x: 0, y: 0 }, { zoom: 2, x: 0.3, y: 0.2 }] as const;
  first.frame_count = 600;
  first.camera.segments = Array.from({ length: 200 }, (_, index) => {
    const isStill = index % 2 === 0;
    const from = views[Math.floor(index / 2) % 2] ?? views[0];
    const next = views[Math.floor(index / 2 + 1) % 2] ?? views[0];
    return { scene_start_frame: index * 3, scene_end_frame: index * 3 + 3, from: { ...from }, to: { ...(isStill ? from : next) } };
  });
  const shortScene = (template: RenderManifest['scenes'][number], index: number, frames: number) => {
    const scene = { ...structuredClone(template), id: `scn_short_${index}`, first_frame: 600 + index, frame_count: frames };
    scene.camera.segments = [{ scene_start_frame: 0, scene_end_frame: frames, from: { ...views[0] }, to: { ...views[0] } }];
    return scene;
  };
  const singleFrames = [second, third, second, third].map((template, index) => shortScene(template, index, 1));
  manifest.scenes = [first, ...singleFrames, shortScene(second, 4, 2)];
  manifest.total_frames = 606;
  return manifest;
}

// Before the steps of a scene shared one filter, this took 2.0 GB. Linux keeps a process's
// highest memory use in /proc/<pid>/status (VmHWM, in kB); elsewhere only the frames are checked.
test('200 camera steps are drawn on the right frames without filling the memory', async () => {
  const folder = await copyOfJob();
  const manifest = manyStepManifest();
  const peakFile = join(scratch, 'peak-memory.txt');
  const recordPeak = `"$REAL" "$@" & child=$!; while kill -0 $child 2>/dev/null; do grep VmHWM /proc/$child/status > '${peakFile}.new' 2>/dev/null && mv '${peakFile}.new' '${peakFile}'; sleep 0.05; done; wait $child`;
  await withFake(recordPeak, async (options) => {
    const result = await exported(await exportVideo(request(folder, manifest), options));
    const frames = await decodeGrayFrames(result.videoPath, SIZE.width, SIZE.height, 25);
    const shortSceneFrames = await decodeGrayFrames(result.videoPath, SIZE.width, SIZE.height, 1, 600);
    assert.equal(shortSceneFrames.size, 6);
    for (const [frameNumber, gray] of [...frames, ...shortSceneFrames]) {
      const view = frameAt(manifest, frameNumber);
      const picture = { width: view.picture.width_px, height: view.picture.height_px };
      const measured = markerEdgeError(gray, SIZE.width, SIZE.height, view, picture);
      assert.ok(measured.markersMeasured >= 1 && measured.maxErrorPx <= 2, `frame ${frameNumber}: ${JSON.stringify(measured)}`);
    }
  });
  if (process.platform === 'linux') {
    const peakKilobytes = Number(/VmHWM:\s+(\d+)/.exec(await readFile(peakFile, 'utf8'))?.[1]);
    assert.ok(peakKilobytes < 1_000_000, `FFmpeg used ${peakKilobytes} kB`);
  }
});

// Mean absolute difference between two gray frames over x 25-75 %, y 80-95 % (the caption band).
function bandDifference(a: Uint8Array, b: Uint8Array): number {
  let sum = 0;
  let count = 0;
  for (let y = Math.round(SIZE.height * 0.8); y < Math.round(SIZE.height * 0.95); y += 1) {
    for (let x = Math.round(SIZE.width * 0.25); x < Math.round(SIZE.width * 0.75); x += 1) {
      sum += Math.abs((a[y * SIZE.width + x] ?? 0) - (b[y * SIZE.width + x] ?? 0));
      count += 1;
    }
  }
  return sum / count;
}

test('the caption band is drawn during cues and nowhere else', async () => {
  const captionedSamples = await decodeGrayFrames(captioned.videoPath, SIZE.width, SIZE.height, 60);
  const plainSamples = await decodeGrayFrames(plain.videoPath, SIZE.width, SIZE.height, 60);
  for (const frameNumber of [0, 60, 120, 180]) {
    const difference = bandDifference(captionedSamples.get(frameNumber) as Uint8Array, plainSamples.get(frameNumber) as Uint8Array);
    assert.ok(difference > 30, `frame ${frameNumber}: difference ${difference}`);
  }
  // Scene 3 (frames 210 to 239) has no narration, so no caption.
  const captionedScene3 = await decodeGrayFrames(captioned.videoPath, SIZE.width, SIZE.height, 1, 210);
  const plainScene3 = await decodeGrayFrames(plain.videoPath, SIZE.width, SIZE.height, 1, 210);
  assert.equal(captionedScene3.size, 30);
  for (const [frameNumber, gray] of captionedScene3) {
    const difference = bandDifference(gray, plainScene3.get(frameNumber) as Uint8Array);
    assert.ok(difference < 4, `frame ${frameNumber}: difference ${difference}`);
  }
});

// Delete TMPDIR if it was unset: assigning undefined to process.env stores the text "undefined".
async function withTmpdir<T>(folder: string, run: () => Promise<T>): Promise<T> {
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = folder;
  try {
    return await run();
  } finally {
    if (saved === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved;
  }
}

test('an export adds only video.mp4 to the job folder and leaves no temporary folder', async () => {
  const folder = await copyOfJob();
  const ownTmp = await mkdtemp(join(scratch, 'tmp-'));
  const before = await listing(folder);
  await withTmpdir(ownTmp, async () => exported(await exportVideo(request(folder, plainManifest))));
  assert.deepStrictEqual(await listing(folder), [...before, 'video.mp4'].sort());
  assert.deepStrictEqual(await readdir(ownTmp), []);
});

async function withFake(body: string, run: (options: ExportOptions) => Promise<void>): Promise<void> {
  const fake = await writeFakeFfmpeg(body);
  try {
    await run({ tools: { ffmpeg: fake } });
  } finally {
    await rm(dirname(fake), { recursive: true, force: true });
  }
}

test('ffmpeg failing half way leaves no video and no partial file', async () => {
  const folder = await copyOfJob();
  const before = await listing(folder);
  await withFake('printf partial > "$last"; echo boom >&2; exit 1', async (options) => {
    const result = await exportVideo(request(folder, plainManifest), options);
    assert.deepStrictEqual(result, { status: 'failed', code: 'ffmpeg_failed', message: 'FFmpeg stopped with exit code 1: boom. No video was written.' });
  });
  assert.deepStrictEqual(await listing(folder), before);
});

test('ffmpeg running past the time limit is stopped', async () => {
  const folder = await copyOfJob();
  const before = await listing(folder);
  const startedAt = Date.now();
  await withFake('printf partial > "$last"; exec sleep 30', async (options) => {
    const result = await exportVideo(request(folder, plainManifest), { ...options, timeoutMs: 500 });
    assert.equal(result.status === 'failed' ? result.code : result.status, 'ffmpeg_timed_out');
    assert.ok(result.status === 'failed' && result.message === 'FFmpeg did not finish within 0.5 seconds and was stopped. No video was written.');
  });
  assert.ok(Date.now() - startedAt < 30_000);
  assert.deepStrictEqual(await listing(folder), before);
});

test('a video that does not match the manifest is not kept', async () => {
  const folder = await copyOfJob();
  const oneFrame = join(scratch, 'one-frame.mp4');
  const made = await runNativeProgram(
    'ffmpeg',
    ['-nostdin', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=black:s=1280x720', '-frames:v', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '30', `file:${oneFrame}`],
    { timeoutMs: 120_000 },
  );
  assert.equal(made.outcome, 'finished');
  await withFake(`cp '${oneFrame}' "$last"`, async (options) => {
    const result = await exportVideo(request(folder, plainManifest), options);
    assert.deepStrictEqual(result, {
      status: 'failed',
      code: 'output_check_failed',
      message: 'The exported video has 1 frames, where the manifest asks for 240 frames, so it was not kept.',
    });
  });
  assert.ok(!(await readdir(folder)).includes('video.mp4'));
});

// Without the tags a player guesses the colour rule, and may guess the wrong one.
test('a video without the colour tags is not kept', async () => {
  const folder = await copyOfJob();
  const black = `color=black:s=${SIZE.width}x${SIZE.height}:r=30`;
  const writeUntagged = `exec "$REAL" -nostdin -loglevel error -y -f lavfi -i ${black} -frames:v 240 -c:v libx264 -preset ultrafast -pix_fmt yuv420p -f mp4 "file:$last"`;
  await withFake(writeUntagged, async (options) => {
    const result = await exportVideo(request(folder, plainManifest), options);
    assert.deepStrictEqual(result, {
      status: 'failed',
      code: 'output_check_failed',
      message: 'The exported video has the colour tags unknown unknown unknown unknown, where the manifest asks for the colour tags tv bt709 bt709 bt709, so it was not kept.',
    });
  });
  assert.ok(!(await readdir(folder)).includes('video.mp4'));
});

test('a picture symlinked outside the job folder is refused', async () => {
  const folder = await copyOfJob();
  const outside = await mkdtemp(join(scratch, 'outside-'));
  await cp(join(folder, MARKER_PICTURE_4X3), join(outside, 'elsewhere.png'));
  await rm(join(folder, MARKER_PICTURE_4X3));
  await symlink(join(outside, 'elsewhere.png'), join(folder, MARKER_PICTURE_4X3));
  const result = await exportVideo(request(folder, plainManifest));
  assert.deepStrictEqual(result, {
    status: 'failed',
    code: 'picture_outside_job_folder',
    message: `The picture ${MARKER_PICTURE_4X3} for scene scn_02 leads outside the job folder; refusing to read it. No video was written.`,
  });
});

test('a missing picture is picture_missing', async () => {
  const folder = await copyOfJob();
  await rm(join(folder, MARKER_PICTURE_4X3));
  const result = await exportVideo(request(folder, plainManifest));
  assert.equal(result.status === 'failed' ? result.code : result.status, 'picture_missing');
  assert.ok(result.status === 'failed' && result.message === `The picture ${MARKER_PICTURE_4X3} for scene scn_02 is missing from the job folder. No video was written.`);
});

test('a picture that is not the one the manifest pins is refused', async () => {
  const folder = await copyOfJob();
  await writeColourPicture(join(folder, MARKER_PICTURE_4X3), 1920, 1440, '0xc82832');
  const before = await listing(folder);
  const result = await exportVideo(request(folder, plainManifest));
  assert.deepStrictEqual(result, {
    status: 'failed',
    code: 'picture_changed',
    message: `The picture ${MARKER_PICTURE_4X3} for scene scn_02 is not the one deck.json names (its sha256 is different); run decompose again. No video was written.`,
  });
  assert.deepStrictEqual(await listing(folder), before);
});

test('a different font file is font_mismatch', async () => {
  const folder = await copyOfJob();
  const result = await exportVideo({ ...request(folder, plainManifest), fontPath: CAPTION_METRICS_PATH });
  assert.deepStrictEqual(result, {
    status: 'failed',
    code: 'font_mismatch',
    message: `The caption font file ${CAPTION_METRICS_PATH} is not the one the manifest pins (sha256 bd68706b7bf8...); restore packages/render/fonts/Inter-SemiBold.otf. No video was written.`,
  });
});

test('an output name with a folder in it is a programming error', async () => {
  await assert.rejects(exportVideo(request(markerJob, plainManifest, '../video.mp4')));
});

test('exportTimeoutMs gives 60 seconds plus 2 per second of video', () => {
  assert.equal(exportTimeoutMs(240), 76_000);
  assert.equal(exportTimeoutMs(2076), 200_000);
});


// A plain red picture, made by FFmpeg, to stand in for a file FFmpeg must never read.
async function writeRedDecoy(path: string, width: number, height: number): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const made = await runNativeProgram(
    'ffmpeg',
    ['-nostdin', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=red:s=${width}x${height}`, '-frames:v', '1', `file:${path}`],
    { timeoutMs: 120_000 },
  );
  assert.equal(made.outcome, 'finished');
}

// The mean gray value of a frame: about 230 for the white marker picture, about 80 for red.
function meanGray(gray: Uint8Array): number {
  let sum = 0;
  for (const value of gray) {
    sum += value;
  }
  return sum / gray.length;
}

async function assertFirstFrameIsTheSlide(videoPath: string): Promise<void> {
  const frames = await decodeGrayFrames(videoPath, SIZE.width, SIZE.height, 1000);
  const firstFrame = frames.get(0);
  assert.ok(firstFrame !== undefined);
  const mean = meanGray(firstFrame);
  assert.ok(mean > 150, `frame 0 has mean gray ${mean.toFixed(1)}: FFmpeg read the red decoy, not the slide`);
}

// FFmpeg's image reader takes '%d' in a file name as a numbered pattern (x%d.png -> x1.png),
// so without '-pattern_type none' it would open a file the containment check never saw.
test('a job folder named job%d is read as itself, not as the sibling job1', async () => {
  const parent = await mkdtemp(join(scratch, 'percent-'));
  const folder = join(parent, 'job%d');
  await cp(markerJob, folder, { recursive: true });
  await writeRedDecoy(join(parent, 'job1', MARKER_PICTURE_16X9), 1920, 1080);
  await writeRedDecoy(join(parent, 'job1', MARKER_PICTURE_4X3), 1920, 1440);
  const result = await exported(await exportVideo(request(folder, plainManifest)));
  await assertFirstFrameIsTheSlide(result.videoPath);
});

test('a picture named assets/x%d.png is read as itself, not as assets/x1.png', async () => {
  const folder = await copyOfJob();
  const percentPicture = 'assets/x%d.png';
  await cp(join(folder, MARKER_PICTURE_16X9), join(folder, percentPicture));
  await writeRedDecoy(join(folder, 'assets/x1.png'), 1920, 1080);
  const manifest = structuredClone(plainManifest);
  const firstScene = manifest.scenes[0];
  assert.ok(firstScene !== undefined);
  firstScene.picture.path = percentPicture;
  const result = await exported(await exportVideo(request(folder, manifest)));
  await assertFirstFrameIsTheSlide(result.videoPath);
});

// The version decides how the graph file is handed over; an FFmpeg whose version cannot be read
// is refused by name before anything is written, instead of being guessed to be FFmpeg 6.
test('an FFmpeg whose version cannot be read is ffmpeg_version_unreadable', async () => {
  const folder = await copyOfJob();
  const before = await listing(folder);
  const versionLine = "echo 'ffmpeg version custom_build Copyright the FFmpeg developers'; echo 'configuration: --enable-libx264'";
  const checks = `case "$*" in *-version*) ${versionLine}; exit 0 ;; *) exec "$REAL" "$@" ;; esac`;
  const fake = await writeFakeFfmpeg('exit 99', checks);
  try {
    const result = await exportVideo(request(folder, plainManifest), { tools: { ffmpeg: fake } });
    assert.deepStrictEqual(result, {
      status: 'failed',
      code: 'ffmpeg_version_unreadable',
      message:
        'The installed FFmpeg gives its version as "custom_build", which cannot be read, so the way to pass it the filter graph cannot be chosen; ' +
        'install a release build of FFmpeg 6.1 or later. No video was written.',
    });
  } finally {
    await rm(dirname(fake), { recursive: true, force: true });
  }
  assert.deepStrictEqual(await listing(folder), before);
});

// A folder where the video should go makes the final rename fail (EISDIR). That ends in one
// typed sentence, not a thrown error, and the partial file and temporary folder are still removed.
test('a folder named video.mp4 in the way is export_write_failed, and cleanup still runs', async () => {
  const folder = await copyOfJob();
  await mkdir(join(folder, 'video.mp4'));
  const before = await listing(folder);
  const ownTmp = await mkdtemp(join(scratch, 'tmp-'));
  const result = await withTmpdir(ownTmp, () => exportVideo(request(folder, plainManifest)));
  const target = join(folder, 'video.mp4');
  assert.deepStrictEqual(result, {
    status: 'failed',
    code: 'export_write_failed',
    message: `The export could not finish a file operation (EISDIR, rename to ${target}); check that the disk has room and that nothing else named video.mp4 is in the way. No video was written.`,
  });
  assert.deepStrictEqual(await listing(folder), before);
  assert.deepStrictEqual(await readdir(ownTmp), []);
});

// A render stopped with Ctrl-C can leave its partial video behind; the next export removes
// such files (they are ours by name) and nothing else, even when it then fails.
test('an export first removes partial videos left by an earlier, interrupted export', async () => {
  const folder = await copyOfJob();
  const leftovers = ['.video.mp4.0123456789ab.partial', '.video.mp4.e8776a757670.partial'];
  const notOurs = ['.video.mp4.notours.partial', '.other.mp4.0123456789ab.partial', 'video.mp4.0123456789ab.partial'];
  for (const name of [...leftovers, ...notOurs]) {
    await writeFile(join(folder, name), 'partial');
  }
  const result = await exportVideo(request(folder, plainManifest), { tools: { ffmpeg: join(scratch, 'no-such-ffmpeg') } });
  assert.equal(result.status === 'failed' ? result.code : result.status, 'ffmpeg_missing');
  const names = await readdir(folder);
  for (const name of leftovers) {
    assert.ok(!names.includes(name), `${name} was not removed`);
  }
  for (const name of notOurs) {
    assert.ok(names.includes(name), `${name} was removed`);
  }
});
