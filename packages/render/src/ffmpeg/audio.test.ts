import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RenderManifest } from '../../../contracts/src/render-manifest.ts';
import { sampleRenderManifest } from '../../../contracts/src/testing/sample-render-manifest.ts';
import { demuxerForClip } from './audio-steps.ts';
import { buildFfmpegInvocation, buildFilterGraph } from './filter-graph.ts';
import type { InvocationPaths } from './filter-graph.ts';
import { lowerManifest } from './lower.ts';
import { OUTPUT_SIZES } from './run-plan.ts';

const PATHS: InvocationPaths = {
  picturePaths: ['/job/assets/a.png', '/job/assets/b.png'],
  clipPaths: ['/job/voice/scn_02.m4a'],
  fontPath: '/fonts/Inter-SemiBold.otf',
  textDir: '/work/text',
  graphPath: '/work/graph.txt',
  outputPath: '/job/.video.partial.mp4',
};

// The sample's second scene (30 frames) has a 0.8 s clip; its first (60 frames) is silent.
function spokenManifest(path = 'voice/scn_02.m4a'): RenderManifest {
  const manifest = sampleRenderManifest();
  const second = manifest.scenes[1];
  assert.ok(second !== undefined);
  second.audio = { path, sha256: 'c'.repeat(64), duration_ms: 800 };
  manifest.audio_track = { codec: 'aac', sample_rate_hz: 48_000, channels: 1, bitrate_kbps: 192, tail_frames: 6 };
  return manifest;
}

test('the lowering gives every scene its exact number of samples', () => {
  const plan = lowerManifest(spokenManifest(), OUTPUT_SIZES['720p']);
  assert.deepStrictEqual(plan.audio, {
    sampleRate: 48_000,
    channels: 1,
    bitrateKbps: 192,
    clips: [{ path: 'voice/scn_02.m4a', demuxer: 'mov' }],
    scenes: [
      { samples: 96_000, clipIndex: null },
      { samples: 48_000, clipIndex: 0 },
    ],
  });
});

test('a manifest without audio lowers to a plan with no audio key', () => {
  assert.ok(!('audio' in lowerManifest(sampleRenderManifest(), OUTPUT_SIZES['720p'])));
});

test('the graph pads and trims each clip, fills silent scenes, and joins them', () => {
  const silentPlan = lowerManifest(sampleRenderManifest(), OUTPUT_SIZES['720p']);
  const plan = lowerManifest(spokenManifest(), OUTPUT_SIZES['720p']);
  const videoGraph = buildFilterGraph(silentPlan, '/f.otf', '/t');
  const audioGraph =
    ';anullsrc=r=48000:cl=mono,atrim=end_sample=96000[a0]' +
    ';[2:a:0]aresample=48000:ochl=mono:rematrix_maxval=1,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=mono,asetpts=N/SR/TB,apad=whole_len=48000,atrim=end_sample=48000[a1]' +
    ';[a0][a1]concat=n=2:v=0:a=1[audio]';
  assert.equal(buildFilterGraph(plan, '/f.otf', '/t'), videoGraph + audioGraph);
});

test('the argument list with audio is exactly this', () => {
  const plan = lowerManifest(spokenManifest(), OUTPUT_SIZES['1080p']);
  assert.deepStrictEqual(buildFfmpegInvocation(plan, PATHS).args, [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-n',
    '-f', 'image2', '-pattern_type', 'none', '-i', 'file:/job/assets/a.png',
    '-f', 'image2', '-pattern_type', 'none', '-i', 'file:/job/assets/b.png',
    '-protocol_whitelist', 'file', '-f', 'mov', '-i', 'file:/job/voice/scn_02.m4a',
    '-filter_complex_script', '/work/graph.txt',
    '-map', '[video]', '-map', '[audio]', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '1',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-tune', 'stillimage', '-pix_fmt', 'yuv420p',
    '-r', '30', '-movflags', '+faststart', '-f', 'mp4', 'file:/job/.video.partial.mp4',
  ]);
});

test('the clip paths given must match the plan', () => {
  const plan = lowerManifest(spokenManifest(), OUTPUT_SIZES['720p']);
  assert.throws(() => buildFfmpegInvocation(plan, { ...PATHS, clipPaths: [] }), /1 clips/);
});

test('the reader is chosen by the file name, never by the content', () => {
  assert.equal(demuxerForClip('voice/a.wav'), 'wav');
  assert.equal(demuxerForClip('voice/a.MP3'), 'mp3');
  assert.equal(demuxerForClip('voice/a.m4a'), 'mov');
  assert.equal(demuxerForClip('voice/a.aiff'), 'aiff');
  for (const path of ['voice/a.m3u8', 'voice/a', 'voice/a.wav/b', 'constructor', 'a.constructor']) {
    assert.equal(demuxerForClip(path), null, path);
  }
  assert.throws(() => lowerManifest(spokenManifest('voice/a.m3u8'), OUTPUT_SIZES['720p']), /not a supported audio file/);
});
