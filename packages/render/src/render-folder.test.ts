// SPIKE for the first demo; the planned render step replaces it.
//
// The smoke test: renders a tiny two-scene job (one 4:3 and one 16:9 slide) at
// 320x180 with the real FFmpeg and checks with ffprobe that the frame count, size
// and format are as planned. Skipped, with a message, when FFmpeg is not installed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sceneFrameCount } from './camera.ts';
import { renderFolder } from './render-folder.ts';

const ffmpegInstalled = spawnSync('ffmpeg', ['-version']).error === undefined;
const ffprobeInstalled = spawnSync('ffprobe', ['-version']).error === undefined;
const skipReason = ffmpegInstalled && ffprobeInstalled ? false : 'ffmpeg/ffprobe not installed; install FFmpeg to run the render smoke test';

const SCENE_SECONDS = [1.2, 0.9];

async function makeJobFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-render-test-'));
  await mkdir(join(folder, 'assets'));
  // Two plain pictures made by FFmpeg itself: a 4:3 one and a 16:9 one.
  makePicture(join(folder, 'assets', 'slide-1.png'), 'red', '320x240');
  makePicture(join(folder, 'assets', 'slide-2.png'), 'blue', '320x180');
  const picture = (path: string) => ({ sha256: 'x', media_type: 'image/png', path });
  const deck = {
    id: 'deck_test',
    source: {},
    elements: {},
    units: [
      { id: 'unit_1', index: 0, kind: 'slide', background: picture('assets/slide-1.png') },
      { id: 'unit_2', index: 1, kind: 'slide', background: picture('assets/slide-2.png') },
    ],
  };
  const plan = {
    id: 'plan_test',
    job_id: 'job_test',
    deck_id: 'deck_test',
    total_duration: SCENE_SECONDS[0]! + SCENE_SECONDS[1]!,
    scenes: [
      {
        id: 'scn_01',
        source_unit_id: 'unit_1',
        duration: SCENE_SECONDS[0],
        narration: { text: 'A short first scene with a caption that needs two cues to fit on screen nicely.' },
        focus_order: [{ kind: 'zoom_in', bbox: { x: 0.5, y: 0.5, w: 0.5, h: 0.5 }, start: 0.2, duration: 0.6 }],
      },
      {
        id: 'scn_02',
        source_unit_id: 'unit_2',
        duration: SCENE_SECONDS[1],
        narration: { text: "Second scene: 100% it's fine, with 'quotes' and: colons." },
        focus_order: [],
      },
    ],
  };
  await writeFile(join(folder, 'deck.json'), JSON.stringify(deck));
  await writeFile(join(folder, 'plan.json'), JSON.stringify(plan));
  return folder;
}

function makePicture(path: string, colour: string, size: string): void {
  const made = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${colour}:s=${size}`, '-frames:v', '1', '-y', path]);
  assert.equal(made.status, 0, String(made.stderr));
}

function probeVideo(path: string): Record<string, string> {
  const probe = spawnSync('ffprobe', [
    '-v', 'error', '-count_frames', '-select_streams', 'v:0',
    '-show_entries', 'stream=codec_name,pix_fmt,width,height,r_frame_rate,nb_read_frames',
    '-of', 'default=noprint_wrappers=1', path,
  ], { encoding: 'utf8' });
  assert.equal(probe.status, 0, probe.stderr);
  return Object.fromEntries(probe.stdout.trim().split('\n').map((line) => line.split('=') as [string, string]));
}

test('renders a two-scene job with the planned frame count', { skip: skipReason }, async () => {
  const folder = await makeJobFolder();
  try {
    const result = await renderFolder(folder, { width: 320, height: 180 });
    assert.equal(result.status, 'rendered', result.status === 'failed' ? result.reason : '');
    const expectedFrames = SCENE_SECONDS.reduce((sum, seconds) => sum + sceneFrameCount(seconds), 0);
    const stream = probeVideo(join(folder, 'video.mp4'));
    assert.equal(Number(stream.nb_read_frames), expectedFrames);
    assert.equal(stream.codec_name, 'h264');
    assert.equal(stream.pix_fmt, 'yuv420p');
    assert.equal(stream.r_frame_rate, '30/1');
    assert.equal(`${stream.width}x${stream.height}`, '320x180');
    const vtt = await readFile(join(folder, 'captions.vtt'), 'utf8');
    assert.match(vtt, /^WEBVTT\n/);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('a missing slide picture says how to fix it', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-render-test-'));
  try {
    const deck = { id: 'd', source: {}, elements: {}, units: [{ id: 'unit_1', index: 0, kind: 'slide' }] };
    const plan = {
      id: 'p', job_id: 'j', deck_id: 'd', total_duration: 1,
      scenes: [{ id: 'scn_01', source_unit_id: 'unit_1', duration: 1, narration: { text: 'x' } }],
    };
    await writeFile(join(folder, 'deck.json'), JSON.stringify(deck));
    await writeFile(join(folder, 'plan.json'), JSON.stringify(plan));
    const result = await renderFolder(folder);
    assert.equal(result.status, 'failed');
    assert.match(result.status === 'failed' ? result.reason : '', /scn_01.*without --skip-slide-images/);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
