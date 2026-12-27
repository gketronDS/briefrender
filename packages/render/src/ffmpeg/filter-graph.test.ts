import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sampleRenderManifest } from '../../../contracts/src/testing/sample-render-manifest.ts';
import type { RenderManifest } from '../../../contracts/src/render-manifest.ts';
import { CAPTION_STYLE } from '../captions.ts';
import { buildFfmpegInvocation, buildFilterGraph, formatNumber, graphFileOptionFor } from './filter-graph.ts';
import type { InvocationPaths } from './filter-graph.ts';
import { lowerManifest } from './lower.ts';
import { OUTPUT_SIZES } from './run-plan.ts';

const SAMPLE_PATHS: InvocationPaths = {
  picturePaths: ['/job/assets/a.png', '/job/assets/b.png'],
  fontPath: '/fonts/Inter-SemiBold.otf',
  textDir: '/work/text',
  graphPath: '/work/graph.txt',
  outputPath: '/job/.video.partial.mp4',
};

// One 16:9 scene of 30 frames on the full frame, no cues and no watermark.
function oneStillScene(): RenderManifest {
  const manifest = sampleRenderManifest();
  const first = manifest.scenes[0];
  assert.ok(first !== undefined);
  first.frame_count = 30;
  first.camera.segments = [{ scene_start_frame: 0, scene_end_frame: 30, from: { zoom: 1, x: 0, y: 0 }, to: { zoom: 1, x: 0, y: 0 } }];
  manifest.scenes = [first];
  manifest.total_frames = 30;
  manifest.captions.cues = [];
  return manifest;
}

test('a one-scene still plan gives exactly this graph', () => {
  const plan = lowerManifest(oneStillScene(), OUTPUT_SIZES['720p']);
  const expected =
    '[0:v]scale=1280:720:flags=bicubic,format=gbrp,pad=1280:720:0:0:color=0x1a1a2e,setsar=1,' +
    'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709,loop=loop=1:size=1:start=0,' +
    "perspective=x0='0':y0='0':x1='1280':y1='0':x2='0':y2='720':x3='1280':y3='720':sense=source:eval=frame," +
    "settb=1/30,setpts='if(eq(N,1),30,N+0)',fps=30,trim=end_frame=30[s0];" +
    '[s0]concat=n=1:v=1:a=0,settb=1/30,setpts=N[video]';
  assert.equal(buildFilterGraph(plan, '/f.otf', '/t'), expected);
});

test('a still is drawn once and a move on every frame, by one camera filter', () => {
  const graph = buildFilterGraph(lowerManifest(sampleRenderManifest(), OUTPUT_SIZES['720p']), '/f.otf', '/t');
  // Scene 1 is a still of 30 frames (drawing 0) and a move of 30 (drawings 1 to 30).
  assert.ok(graph.includes("loop=loop=31:size=1:start=0,perspective=x0='if(lt(in-1,1),0,((0+0.25*(in-2)/30)*1280-(1-1/(1+1*(in-2)/30))/2))'"), graph);
  // Drawing 1 is frame 30; the extra drawing 31 marks the scene's end, frame 60.
  assert.ok(graph.includes("setpts='if(eq(N,31),60,N+if(lt(N,1),0,29))',fps=30,trim=end_frame=60[s0]"), graph);
  assert.ok(graph.includes("drawbox=x=479:y=620:w=321:h=64:color=0x000000@0.75:t=fill:enable='between(n,0,44)'"), graph);
  assert.ok(graph.includes(String.raw`drawtext=fontfile=\'/f.otf\':textfile=\'/t/cue-0001-1.txt\':expansion=none:fontsize=32:fontcolor=0xffffff@1:x=640-text_w/2:y=664:y_align=baseline:enable='between(n,0,44)'`), graph);
});

test('the argument list is exactly this', () => {
  const plan = lowerManifest(sampleRenderManifest(), OUTPUT_SIZES['1080p']);
  const invocation = buildFfmpegInvocation(plan, SAMPLE_PATHS);
  assert.deepStrictEqual(invocation.args, [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-n',
    '-f', 'image2', '-pattern_type', 'none', '-i', 'file:/job/assets/a.png',
    '-f', 'image2', '-pattern_type', 'none', '-i', 'file:/job/assets/b.png',
    '-filter_complex_script', '/work/graph.txt',
    '-map', '[video]', '-an',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-tune', 'stillimage', '-pix_fmt', 'yuv420p',
    '-r', '30', '-movflags', '+faststart', '-f', 'mp4', 'file:/job/.video.partial.mp4',
  ]);
});

test('FFmpeg 7 and later read the graph file with -/filter_complex', () => {
  assert.equal(graphFileOptionFor('6.1.1-3ubuntu5'), '-filter_complex_script');
  assert.equal(graphFileOptionFor('7.1'), '-/filter_complex');
  assert.equal(graphFileOptionFor('8.0'), '-/filter_complex');
  assert.equal(graphFileOptionFor('7.1.1-static'), '-/filter_complex');
  const plan = lowerManifest(sampleRenderManifest(), OUTPUT_SIZES['1080p']);
  const args = buildFfmpegInvocation(plan, SAMPLE_PATHS, '-/filter_complex').args;
  assert.deepStrictEqual(args.slice(17, 19), ['-/filter_complex', '/work/graph.txt']);
});

test('builds from git tags (n7.1.1) and from git master are read as FFmpeg 7 or later', () => {
  assert.equal(graphFileOptionFor('n7.1.1'), '-/filter_complex');
  assert.equal(graphFileOptionFor('n6.1.2'), '-filter_complex_script');
  assert.equal(graphFileOptionFor('N-121000-g1234abcd'), '-/filter_complex');
  assert.equal(graphFileOptionFor('2025-01-15-git-4f3c9f2f03-full_build'), '-/filter_complex');
});

test('a version that cannot be read gives no option, rather than a guess', () => {
  assert.equal(graphFileOptionFor('unknown'), null);
  assert.equal(graphFileOptionFor(''), null);
  assert.equal(graphFileOptionFor('custom_build'), null);
});

test('text files and the graph are returned as files', () => {
  const plan = lowerManifest(sampleRenderManifest(), OUTPUT_SIZES['1080p']);
  const invocation = buildFfmpegInvocation(plan, SAMPLE_PATHS);
  assert.deepStrictEqual(invocation.files, [
    { path: '/work/text/cue-0001-1.txt', content: 'Revenue: 100% up' },
    { path: '/work/text/cue-0002-1.txt', content: 'Line one' },
    { path: '/work/text/cue-0002-2.txt', content: '"quoted" {braces}' },
    { path: '/work/graph.txt', content: invocation.filterGraph },
  ]);
});

// drawbox and drawtext turn a colour into YUV with the SD rule. Black, white and grays are the
// same under both rules; any other colour would come out shifted.
test('everything drawn over the video is black, white or gray', () => {
  const manifest = sampleRenderManifest();
  manifest.captions.style = { ...CAPTION_STYLE };
  manifest.watermark = { text: 'Made here', width_em: 6, font_size: 1 / 45, padding_em: 0.3, text_opacity: 0.8, band_opacity: 0.4 };
  const plan = lowerManifest(manifest, OUTPUT_SIZES['720p']);
  assert.equal(plan.overlays.length, 7);
  for (const overlay of plan.overlays) {
    assert.match(overlay.color, /^0x([0-9a-f]{2})\1\1$/);
  }
});

test('no manifest text reaches the graph or the arguments', () => {
  const cueText = "%{pts} a,b;c[d]'e";
  const watermarkText = '%{localtime}';
  const manifest = sampleRenderManifest();
  const firstCue = manifest.captions.cues[0];
  assert.ok(firstCue !== undefined);
  firstCue.lines = [{ text: cueText, width_em: 8 }];
  manifest.watermark = { text: watermarkText, width_em: 6, font_size: 1 / 45, padding_em: 0.3, text_opacity: 0.8, band_opacity: 0.4 };
  const invocation = buildFfmpegInvocation(lowerManifest(manifest, OUTPUT_SIZES['720p']), SAMPLE_PATHS);
  // `pts` alone is in `setpts`, a filter name; what must never appear is the text itself or
  // FFmpeg's expansion syntax `%{`.
  for (const forbidden of [cueText, watermarkText, '%{', 'localtime']) {
    assert.ok(!invocation.filterGraph.includes(forbidden), forbidden);
    assert.ok(invocation.args.every((arg) => !arg.includes(forbidden)), forbidden);
  }
  const contents = invocation.files.map((file) => file.content);
  assert.ok(contents.includes(cueText));
  assert.ok(contents.includes(watermarkText));
});

// The compiler never makes such a text; the builder checks anyway, so the rule holds here too.
test('a text with a line break is refused by the builder', () => {
  const plan = lowerManifest(sampleRenderManifest(), OUTPUT_SIZES['720p']);
  for (const lineBreak of ['\n', '\r']) {
    const broken = structuredClone(plan);
    const firstText = broken.textFiles[0];
    assert.ok(firstText !== undefined);
    firstText.text = `first${lineBreak}second`;
    assert.throws(() => buildFfmpegInvocation(broken, SAMPLE_PATHS), /cue-0001-1\.txt holds a line break/);
  }
});

// 60 scenes, each of 10 camera segments of 10 frames and one cue.
function sixtySceneManifest(): RenderManifest {
  const manifest = sampleRenderManifest();
  const template = manifest.scenes[0];
  assert.ok(template !== undefined);
  manifest.scenes = Array.from({ length: 60 }, (_, sceneIndex) => ({
    ...structuredClone(template),
    id: `scn_${sceneIndex}`,
    first_frame: sceneIndex * 100,
    frame_count: 100,
    camera: {
      interpolation: 'linear' as const,
      segments: Array.from({ length: 10 }, (_, segmentIndex) => ({
        scene_start_frame: segmentIndex * 10,
        scene_end_frame: segmentIndex * 10 + 10,
        from: { zoom: 1 + (segmentIndex % 2), x: 0, y: 0 },
        to: { zoom: 2 - (segmentIndex % 2), x: 0.25, y: 0.25 },
      })),
    },
  }));
  manifest.total_frames = 6000;
  manifest.captions.cues = manifest.scenes.map((scene, sceneIndex) => ({
    index: sceneIndex + 1,
    scene_id: scene.id,
    start_frame: scene.first_frame,
    end_frame: scene.first_frame + 100,
    lines: [{ text: 'A caption line of ordinary length here', width_em: 19 }],
  }));
  return manifest;
}

// Each `perspective` filter holds 17 MB at 1080p for the whole run, so its number must not grow
// with the number of camera steps.
test('a scene has one perspective filter, however many camera steps it has', () => {
  const plan = lowerManifest(sixtySceneManifest(), OUTPUT_SIZES['1080p']);
  const graph = buildFilterGraph(plan, '/f.otf', '/t');
  const stepCount = plan.scenes.reduce((sum, scene) => sum + scene.steps.length, 0);
  assert.equal(stepCount, 600);
  assert.equal(graph.split('perspective=').length - 1, 60);
});

test('a 60-scene graph goes in a file, not an argument', () => {
  const plan = lowerManifest(sixtySceneManifest(), OUTPUT_SIZES['1080p']);
  const paths = { ...SAMPLE_PATHS, picturePaths: plan.picturePaths.map((path) => `/job/${path}`) };
  const invocation = buildFfmpegInvocation(plan, paths);
  assert.ok(invocation.filterGraph.length > 100_000);
  assert.ok(invocation.args.every((arg) => arg.length <= 4096));
  assert.ok(invocation.args.includes('-filter_complex_script'));
});

test('formatNumber writes numbers FFmpeg reads back exactly', () => {
  assert.equal(formatNumber(0.1), '0.1');
  assert.equal(formatNumber(-0), '0');
  assert.equal(formatNumber(1e-7), '1e-7');
  assert.throws(() => formatNumber(Number.NaN));
  assert.throws(() => formatNumber(Infinity));
});
