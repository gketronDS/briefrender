import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RenderManifest } from '../../../contracts/src/render-manifest.ts';
import { sampleRenderManifest } from '../../../contracts/src/testing/sample-render-manifest.ts';
import { CAPTION_STYLE } from '../captions.ts';
import { presenterCrop, presenterRect } from '../presenter-layout.ts';
import { buildFfmpegInvocation, buildFilterGraph } from './filter-graph.ts';
import type { InvocationPaths } from './filter-graph.ts';
import { lowerManifest } from './lower.ts';
import { OUTPUT_SIZES } from './run-plan.ts';

const PATHS: InvocationPaths = {
  picturePaths: ['/job/assets/a.png', '/job/assets/b.png'],
  clipPaths: ['/job/voice/scn_02.wav'],
  fontPath: '/f.otf',
  textDir: '/t',
  graphPath: '/t/graph.txt',
  outputPath: '/job/.video.partial.mp4',
};

// The sample's second scene (30 frames) is spoken, with 0.8 s of sound.
function spokenManifest(): RenderManifest {
  const manifest = sampleRenderManifest();
  const second = manifest.scenes[1];
  assert.ok(second !== undefined);
  second.audio = { path: 'voice/scn_02.wav', sha256: 'c'.repeat(64), duration_ms: 800 };
  manifest.audio_track = { codec: 'aac', sample_rate_hz: 48_000, channels: 1, bitrate_kbps: 192, tail_frames: 6 };
  return manifest;
}

function manifestWithFace(durationMs = 800): RenderManifest {
  const manifest = spokenManifest();
  const second = manifest.scenes[1];
  assert.ok(second !== undefined);
  second.presenter = {
    path: 'voice/takes/scn_02/take-1.mp4',
    sha256: 'd'.repeat(64),
    duration_ms: durationMs,
    width_px: 1280,
    height_px: 720,
    crop: presenterCrop(1280, 720),
    rect: presenterRect('bottom_right', 'medium', CAPTION_STYLE),
  };
  return manifest;
}

test('the camera file is read after the pictures and the clips', () => {
  const plan = lowerManifest(manifestWithFace(), OUTPUT_SIZES['1080p']);
  assert.deepEqual(plan.presenterPaths, ['voice/takes/scn_02/take-1.mp4']);
  assert.ok(!('presenter' in (plan.scenes[0] ?? {})));
  assert.deepEqual(plan.scenes[1]?.presenter, {
    input: 3,
    pictures: 24,
    source: { x: 280, y: 0, width: 720, height: 720 },
    target: { x: 1500, y: 538, width: 324, height: 324 },
  });
  // A file longer than its scene of 30 frames is cut there.
  assert.equal(lowerManifest(manifestWithFace(5000), OUTPUT_SIZES['1080p']).scenes[1]?.presenter?.pictures, 30);
});

test('only the scene with a face gets the three extra chains', () => {
  const without = buildFilterGraph(lowerManifest(spokenManifest(), OUTPUT_SIZES['720p']), '/f.otf', '/t');
  const withFace = buildFilterGraph(lowerManifest(manifestWithFace(), OUTPUT_SIZES['720p']), '/f.otf', '/t');
  const added =
    '[v1];[3:v:0]settb=1/30,setpts=N,trim=end_frame=24,crop=720:720:280:0,scale=216:216:flags=bicubic:out_color_matrix=bt709:out_range=tv,format=yuv420p,setsar=1[p1]' +
    ';[v1][p1]overlay=x=1000:y=358:eof_action=repeat[s1]';
  assert.equal(withFace, without.replace('trim=end_frame=30[s1]', `trim=end_frame=30${added}`));
});

test('the reader and the decoder are fixed, and only local files can be opened', () => {
  const plan = lowerManifest(manifestWithFace(), OUTPUT_SIZES['720p']);
  const args = buildFfmpegInvocation(plan, { ...PATHS, presenterPaths: ['/job/voice/takes/scn_02/take-1.mp4'] }).args;
  const clipAt = args.indexOf('file:/job/voice/scn_02.wav');
  assert.deepEqual(args.slice(clipAt + 1, clipAt + 12), [
    '-protocol_whitelist', 'file', '-threads', '1', '-noautorotate', '-f', 'mov', '-c:v', 'h264', '-i', 'file:/job/voice/takes/scn_02/take-1.mp4',
  ]);
  assert.throws(() => buildFfmpegInvocation(plan, PATHS), /1 presenters, but 0/);
  assert.ok(!('presenterPaths' in lowerManifest(spokenManifest(), OUTPUT_SIZES['720p'])));
});
