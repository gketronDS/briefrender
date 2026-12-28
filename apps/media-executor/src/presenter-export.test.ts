// Real exports that show the speaker's face. Needs FFmpeg.
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import type { RenderManifest } from '../../../packages/contracts/src/render-manifest.ts';
import { DEFAULT_ENCODER_SETTINGS, OUTPUT_SIZES } from '../../../packages/render/src/ffmpeg/run-plan.ts';
import { CAPTION_FONT_PATH } from '../../../packages/render/src/font-metrics.ts';
import { frameAt } from '../../../packages/render/src/frame-at.ts';
import { presenterPixels } from '../../../packages/render/src/frame-pixels.ts';
import type { PixelBox, PixelSize } from '../../../packages/render/src/frame-pixels.ts';
import type { PresenterChoice, PresenterFace } from '../../../packages/render/src/presenter-layout.ts';
import { exportVideo } from './ffmpeg-export.ts';
import type { ExportRequest } from './ffmpeg-export.ts';
import { runTestFfmpeg, writeToneClip } from './testing/audio.ts';
import { pictureLevel, writeColourCamera, writeNumberedCamera } from './testing/camera-file.ts';
import { writeFakeFfmpeg } from './testing/fake-ffmpeg.ts';
import { decodeVideoFrame, pixelAt } from './testing/frame-pixels.ts';
import { compileMarkerJob, writeMarkerJob } from './testing/marker-job.ts';
import { assertFfmpegInstalled } from './testing/markers.ts';

await assertFfmpegInstalled();

const HD = OUTPUT_SIZES['720p'];
const PLAIN = { burnedCaptions: false, watermarkText: null };

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-presenter-export-test-'));
after(() => rm(scratch, { recursive: true, force: true }));
const job = join(scratch, 'job');
await writeMarkerJob(job);

// 36, 27 and 21 frames with their tails.
const clips = new Map([
  ['scn_01', await writeToneClip(job, 'voice/scn_01.wav', 440, 1000)],
  ['scn_02', await writeToneClip(job, 'voice/scn_02.wav', 440, 700)],
  ['scn_03', await writeToneClip(job, 'voice/scn_03.wav', 440, 500)],
]);

function cameraOptions(sceneId: string, widthPx: number, heightPx: number, pictureCount: number) {
  return { widthPx, heightPx, pictureCount, audioSha256: clips.get(sceneId)?.sha256 ?? '' };
}

// The first file is shorter than its scene, the third is longer; the second scene has none.
const numbered = new Map<string, PresenterFace>([
  ['scn_01', await writeNumberedCamera(job, 'voice/takes/scn_01/take-1.mp4', cameraOptions('scn_01', 1280, 720, 30))],
  ['scn_03', await writeNumberedCamera(job, 'voice/takes/scn_03/take-1.mp4', cameraOptions('scn_03', 640, 480, 60))],
]);

function request(jobFolder: string, manifest: RenderManifest, size: PixelSize, outputFileName: string): ExportRequest {
  return { jobFolder, manifest, size, encoder: DEFAULT_ENCODER_SETTINGS, outputFileName, fontPath: CAPTION_FONT_PATH };
}

async function exported(manifest: RenderManifest, size: PixelSize, outputFileName: string): Promise<string> {
  const result = await exportVideo(request(job, manifest, size, outputFileName));
  assert.ok(result.status === 'exported', JSON.stringify(result));
  assert.equal(result.probe.frames, manifest.total_frames);
  return result.videoPath;
}

// The brightness of every pixel, exactly as the video stores it, frame after frame.
async function decodeLuma(videoPath: string, size: PixelSize): Promise<Uint8Array[]> {
  const rawPath = `${videoPath}.luma`;
  await runTestFfmpeg(['-i', `file:${videoPath}`, '-vf', 'extractplanes=y', '-fps_mode', 'passthrough', '-f', 'rawvideo', `file:${rawPath}`]);
  const raw = new Uint8Array(await readFile(rawPath));
  const frameBytes = size.width * size.height;
  return Array.from({ length: raw.length / frameBytes }, (_, index) => raw.subarray(index * frameBytes, (index + 1) * frameBytes));
}

// How far the compression moves a flat gray, and how far beside a sharp edge.
const FLAT_TOLERANCE = 6;
const EDGE_TOLERANCE = 25;

// The part of a box's pixels that have this brightness, from 0 to 1.
function shareAtLevel(luma: Uint8Array, size: PixelSize, box: PixelBox, level: number, tolerance = FLAT_TOLERANCE): number {
  let matching = 0;
  for (let y = box.y; y < box.y + box.height; y += 1) {
    for (let x = box.x; x < box.x + box.width; x += 1) {
      const difference = Math.abs((luma[y * size.width + x] ?? 0) - level);
      matching += difference <= tolerance ? 1 : 0;
    }
  }
  return matching / (box.width * box.height);
}

// The four lines of pixels just inside a box, or `outset` pixels further out.
function borderLines(box: PixelBox, outset: number): PixelBox[] {
  const { x, y, width, height } = box;
  return [
    { x, y: y - outset, width, height: 1 },
    { x, y: y + height - 1 + outset, width, height: 1 },
    { x: x - outset, y, width: 1, height },
    { x: x + width - 1 + outset, y, width: 1, height },
  ];
}

function faceBoxAt(manifest: RenderManifest, frame: number, size: PixelSize): PixelBox | null {
  const view = frameAt(manifest, frame).presenter;
  return view === null ? null : presenterPixels(view, size).target;
}

// Scene 1 zooms and pans, so its slide moves under the face.
const captioned = { burnedCaptions: true, watermarkText: 'Made with Briefrender' };

for (const [sizeName, corner, faceSize] of [['720p', 'bottom_right', 'large'], ['1080p', 'top_left', 'small']] as const) {
  test(`scene frame k shows picture k, on the pixels the manifest says, at ${sizeName}`, async () => {
    const size = OUTPUT_SIZES[sizeName];
    const manifest = await compileMarkerJob(job, captioned, clips, { corner, size: faceSize, faces: numbered });
    assert.deepEqual(manifest.scenes.map((scene) => scene.frame_count), [36, 27, 21]);
    const frames = await decodeLuma(await exported(manifest, size, `${sizeName}.mp4`), size);
    assert.equal(frames.length, 84);

    // Told apart from frameAt on purpose: the first file has 30 pictures, and the last is held.
    const expectedPicture = (frame: number): number => (frame < 36 ? Math.min(frame, 29) : frame - 63);
    const firstBox = faceBoxAt(manifest, 0, size);
    assert.ok(firstBox !== null);
    for (const [frame, luma] of frames.entries()) {
      const box = faceBoxAt(manifest, frame, size);
      if (frame >= 36 && frame < 63) {
        assert.equal(box, null);
        continue;
      }
      // The camera moves do not move it.
      assert.deepEqual(box, firstBox);
      const level = pictureLevel(expectedPicture(frame));
      // The whole square is the face: no caption, no watermark and no slide shows in it.
      assert.ok(shareAtLevel(luma, size, firstBox, level) > 0.98, `frame ${frame} does not show picture ${expectedPicture(frame)}`);
      for (const line of borderLines(firstBox, 0)) {
        assert.ok(shareAtLevel(luma, size, line, level, EDGE_TOLERANCE) > 0.9, `frame ${frame}: the face stops short of ${JSON.stringify(line)}`);
      }
      // Middle grays only: the slide is white and black, on a dark canvas. Where the camera zooms,
      // the blurred edge of a black square can be gray too, but not along a whole line.
      if (level > 80 && level < 190) {
        for (const line of borderLines(firstBox, 1)) {
          assert.ok(shareAtLevel(luma, size, line, level, EDGE_TOLERANCE) < 0.5, `frame ${frame}: the face reaches ${JSON.stringify(line)}`);
        }
      }
    }
    // In the scene without a face, its place shows the slide, which is not one flat gray.
    const between = frames[45];
    assert.ok(between !== undefined && shareAtLevel(between, size, firstBox, 235) > 0.5);
  });
}

test('the middle square of a wide, a 4:3 and a tall camera picture is not squashed', async () => {
  const shapes = [['scn_01', 1280, 720], ['scn_02', 960, 720], ['scn_03', 404, 720]] as const;
  const faces = new Map<string, PresenterFace>();
  for (const [sceneId, widthPx, heightPx] of shapes) {
    faces.set(sceneId, await writeNumberedCamera(job, `voice/takes/${sceneId}/disc.mp4`, { ...cameraOptions(sceneId, widthPx, heightPx, 3), withDisc: true }));
  }
  const manifest = await compileMarkerJob(job, PLAIN, clips, { corner: 'top_right', size: 'large', faces });
  const frames = await decodeLuma(await exported(manifest, HD, 'discs.mp4'), HD);
  for (const scene of manifest.scenes) {
    const luma = frames[scene.first_frame + 1];
    const box = faceBoxAt(manifest, scene.first_frame, HD);
    assert.ok(luma !== undefined && box !== null);
    const isDark = (x: number, y: number): boolean => (luma[y * HD.width + x] ?? 0) < 126;
    const side = box.width;
    const offsets = Array.from({ length: side }, (_, index) => index);
    const middleRow = offsets.filter((offset) => isDark(box.x + offset, box.y + side / 2)).length;
    const middleColumn = offsets.filter((offset) => isDark(box.x + side / 2, box.y + offset)).length;
    const area = offsets.flatMap((y) => offsets.filter((x) => isDark(box.x + x, box.y + y))).length;
    const label = `${scene.id}: ${middleRow} wide, ${middleColumn} high, in ${side}`;
    assert.ok(middleRow >= side - 3 && middleColumn >= side - 3, label);
    assert.ok(Math.abs(area / side ** 2 - Math.PI / 4) < 0.01, `${label}, area ${area / side ** 2}`);
  }
});

test('a known colour comes back, also from a file with the SD rule and full range', async () => {
  const colour = [0, 160, 80];
  const faces = new Map<string, PresenterFace>([
    ['scn_01', await writeColourCamera(job, 'voice/takes/scn_01/hd.mp4', '0x00a050', 'bt709', cameraOptions('scn_01', 320, 180, 3))],
    ['scn_02', await writeColourCamera(job, 'voice/takes/scn_02/sd.mp4', '0x00a050', 'sd_full_range', cameraOptions('scn_02', 320, 180, 3))],
  ]);
  const manifest = await compileMarkerJob(job, PLAIN, clips, { corner: 'top_left', size: 'medium', faces });
  const videoPath = await exported(manifest, HD, 'colours.mp4');
  for (const scene of manifest.scenes.slice(0, 2)) {
    const box = faceBoxAt(manifest, scene.first_frame, HD);
    assert.ok(box !== null);
    const picture = await decodeVideoFrame(videoPath, HD, scene.first_frame + 1);
    const pixel = pixelAt(picture, box.x + box.width / 2, box.y + box.height / 2);
    const largestError = Math.max(...pixel.map((channel, index) => Math.abs(channel - (colour[index] ?? 0))));
    assert.ok(largestError <= 4, `${scene.id}: ${pixel.join(',')}`);
  }
});

test('a camera file that is not what the manifest says is refused by name', async () => {
  const folder = join(scratch, 'bad-camera');
  await cp(job, folder, { recursive: true });
  const choice: PresenterChoice = { corner: 'top_left', size: 'small', faces: new Map([...numbered].slice(0, 1)) };
  const manifest = await compileMarkerJob(folder, PLAIN, clips, choice);
  const camera = join(folder, 'voice/takes/scn_01/take-1.mp4');
  const refusal = async () => {
    const result = await exportVideo(request(folder, manifest, HD, 'refused.mp4'));
    assert.ok(result.status === 'failed', JSON.stringify(result));
    return [result.code, result.message];
  };
  const named = 'The camera video "voice/takes/scn_01/take-1.mp4" for scene "scn_01"';

  await cp(join(job, 'voice/takes/scn_03/take-1.mp4'), camera);
  assert.deepEqual(await refusal(), ['presenter_unusable', `${named} is 640 x 480 pixels, where the manifest says 1280 x 720; record the scene again. No video was written.`]);
  await runTestFfmpeg(['-y', '-i', `file:${join(job, 'voice/takes/scn_01/take-1.mp4')}`, '-r', '25', '-c:v', 'libx264', '-preset', 'ultrafast', `file:${camera}`]);
  assert.deepEqual(await refusal(), ['presenter_unusable', `${named} is not H.264 video in yuv420p at a constant 30 pictures a second; record the scene again. No video was written.`]);
  // A playlist that names another file is not followed.
  await writeFile(camera, `#EXTM3U\n#EXTINF:1,\nfile:${join(job, 'voice/scn_01.wav')}\n`);
  assert.deepEqual(await refusal(), ['presenter_unusable', `${named} cannot be read as an MP4 video; record the scene again. No video was written.`]);
  await rm(camera);
  assert.deepEqual(await refusal(), ['presenter_missing', `${named} is missing from the job folder. No video was written.`]);
  await symlink(join(job, 'voice/takes/scn_01/take-1.mp4'), camera);
  assert.deepEqual(await refusal(), ['presenter_outside_job_folder', `${named} leads outside the job folder; refusing to read it. No video was written.`]);
});

// Without a refusal every later picture is shown too early, or the face stands still, and nobody is told.
test('a camera file with missing pictures, too few pictures or no colour tags is refused by name', async () => {
  const folder = join(scratch, 'uneven-camera');
  await cp(job, folder, { recursive: true });
  const manifest = await compileMarkerJob(folder, PLAIN, clips, { corner: 'top_left', size: 'small', faces: new Map([...numbered].slice(0, 1)) });
  const good = join(job, 'voice/takes/scn_01/take-1.mp4');
  const camera = join(folder, 'voice/takes/scn_01/take-1.mp4');
  const notConstant = 'is not H.264 video in yuv420p at a constant 30 pictures a second';
  const untagged = 'setparams=range=unknown:color_primaries=unknown:color_trc=unknown:colorspace=unknown';
  const cases: [name: string, change: string[], problem: string][] = [
    ['five pictures left out', ['-vf', "select='not(between(n,5,9))'", '-fps_mode', 'vfr'], notConstant],
    ['every second picture left out', ['-vf', "select='not(mod(n,2))+lt(n,4)'", '-fps_mode', 'vfr'], notConstant],
    ['too short', ['-frames:v', '28'], 'holds 28 pictures, where the manifest says 30'],
    ['no colour tags', ['-vf', untagged], 'does not say which colours it uses'],
  ];
  for (const [name, change, problem] of cases) {
    await runTestFfmpeg(['-y', '-i', `file:${good}`, ...change, '-c:v', 'libx264', '-preset', 'ultrafast', `file:${camera}`]);
    const result = await exportVideo(request(folder, manifest, HD, 'uneven.mp4'));
    assert.ok(result.status === 'failed', `${name}: ${result.status}`);
    const message = `The camera video "voice/takes/scn_01/take-1.mp4" for scene "scn_01" ${problem}; record the scene again. No video was written.`;
    assert.deepEqual([result.code, result.message], ['presenter_unusable', message], name);
  }
  // Rounding a length may cost one picture, so one is allowed.
  await runTestFfmpeg(['-y', '-i', `file:${good}`, '-frames:v', '29', '-c:v', 'libx264', '-preset', 'ultrafast', `file:${camera}`]);
  assert.equal((await exportVideo(request(folder, manifest, HD, 'uneven.mp4'))).status, 'exported');
});

test('an FFmpeg without the crop filter is refused only for a video with a face', async () => {
  const checks = 'case "$*" in *-filters*) "$REAL" "$@" | grep -v " crop "; exit 0 ;; *) exec "$REAL" "$@" ;; esac';
  const fake = await writeFakeFfmpeg('exit 99', checks);
  const withFace = await compileMarkerJob(job, PLAIN, clips, { corner: 'top_left', size: 'small', faces: numbered });
  const withoutFace = await compileMarkerJob(job, PLAIN, clips);
  const refused = await exportVideo(request(job, withFace, HD, 'none.mp4'), { tools: { ffmpeg: fake } });
  const started = await exportVideo(request(job, withoutFace, HD, 'none.mp4'), { tools: { ffmpeg: fake } });
  await rm(dirname(fake), { recursive: true, force: true });
  assert.ok(refused.status === 'failed' && refused.code === 'filter_missing' && refused.message.includes('lacks the filters crop that'), JSON.stringify(refused));
  // It got as far as the export itself.
  assert.ok(started.status === 'failed' && started.code === 'ffmpeg_failed', JSON.stringify(started));
});
