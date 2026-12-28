import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import type { RenderManifest } from '../../../contracts/src/render-manifest.ts';
import { drawnRenderManifest } from '../../../contracts/src/testing/sample-drawing.ts';
import { frameAt } from '../frame-at.ts';
import { DRAWING_FONT_FOLDER } from '../slide/drawing-fonts.ts';
import { AUDIO_ENCODER, REQUIRED_AUDIO_FILTERS } from './audio-steps.ts';
import { escapeFilterPath } from './escape.ts';
import { buildFfmpegInvocation, buildFilterGraph } from './filter-graph.ts';
import { inputPictures, lowerManifest } from './lower.ts';
import { REQUIRED_PRESENTER_FILTERS } from './presenter-steps.ts';
import { DEFAULT_ENCODER_SETTINGS, OUTPUT_SIZES, REQUIRED_FILTERS } from './run-plan.ts';

const SIZE = OUTPUT_SIZES['720p'];
const LOGO = { picture: { path: 'assets/logo.png', sha256: 'd'.repeat(64), width_px: 300, height_px: 90 }, rect: { x: 0.8, y: 0.05, w: 0.1, h: 0.05 } };

// Scenes: a drawing, a picture, and the same drawing again.
function threeScenes(): RenderManifest {
  const manifest = drawnRenderManifest();
  const [drawn, pictured] = manifest.scenes;
  assert.ok(drawn?.drawing !== undefined && pictured !== undefined);
  drawn.drawing.logo = LOGO;
  const again = { ...structuredClone(drawn), id: 'scn_03', first_frame: manifest.total_frames };
  return { ...manifest, scenes: [drawn, pictured, again], total_frames: manifest.total_frames + drawn.frame_count };
}

test('a drawn scene is made of filters, not of an input', () => {
  const graph = buildFilterGraph(lowerManifest(drawnRenderManifest(), SIZE), '/f.otf', '/t');
  const font = escapeFilterPath(`${DRAWING_FONT_FOLDER}LiberationSans-Bold.ttf`);
  const expectedStart =
    'color=c=0x101820:s=1280x720:r=30:d=0.03,format=rgb24,' +
    'drawbox=x=64:y=360:w=128:h=180:color=0xf2a33a:t=fill,' +
    String.raw`drawtext=fontfile=${font}:textfile=\'/t/scene-01-001.txt\':expansion=none:fontsize=72:fontcolor=0xffffff:x=64:y=216:y_align=baseline,` +
    String.raw`drawtext=fontfile=${font}:textfile=\'/t/scene-01-002.txt\':expansion=none:fontsize=36:fontcolor=0xffffff:x=640-text_w/2:y=324:y_align=baseline,` +
    'setsar=1,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=';
  assert.equal(graph.slice(0, expectedStart.length), expectedStart);
  assert.ok(graph.includes(';[0:v]scale='), 'the picture of the second scene is the first input');
});

test('the inputs are the scene pictures, then the logo once, however many scenes show it', () => {
  const manifest = threeScenes();
  assert.deepEqual(inputPictures(manifest).map(({ path, place, madeBy }) => ({ path, place, madeBy })), [
    { path: 'assets/b.png', place: 'scene scn_02', madeBy: 'decompose' },
    { path: 'assets/logo.png', place: 'the logo', madeBy: 'brief' },
  ]);
  const plan = lowerManifest(manifest, SIZE);
  assert.deepEqual(plan.picturePaths, ['assets/b.png', 'assets/logo.png']);
  const graph = buildFilterGraph(plan, '/f.otf', '/t');
  assert.ok(graph.includes('[d0];[1:v]scale=128:36:flags=bicubic,format=rgba[l0];[d0][l0]overlay=x=1024:y=36:format=rgb,setsar=1'), graph);
  assert.ok(graph.includes('[d2];[1:v]scale=128:36:flags=bicubic,format=rgba[l2];[d2][l2]overlay='), graph);
});

test('the audio clips come after the scene pictures and the logo', () => {
  const manifest = threeScenes();
  const [drawn, pictured] = manifest.scenes;
  assert.ok(drawn !== undefined && pictured !== undefined);
  drawn.audio = { path: 'voice/scn_01.wav', sha256: 'e'.repeat(64), duration_ms: 800 };
  pictured.audio = { path: 'voice/scn_02.mp3', sha256: 'f'.repeat(64), duration_ms: 800 };
  manifest.audio_track = { codec: 'aac', sample_rate_hz: 48_000, channels: 1, bitrate_kbps: 192, tail_frames: 6 };
  const plan = lowerManifest(manifest, SIZE);
  const clipPaths = (plan.audio?.clips ?? []).map((clip) => clip.path);
  const paths = { picturePaths: plan.picturePaths, clipPaths, fontPath: '/f.otf', textDir: '/t', graphPath: '/g', outputPath: '/o' };
  const { args, filterGraph } = buildFfmpegInvocation(plan, paths);
  const inputs = args.filter((_, index) => args[index - 1] === '-i');
  assert.deepEqual(inputs, ['file:assets/b.png', 'file:assets/logo.png', 'file:voice/scn_01.wav', 'file:voice/scn_02.mp3']);
  // Per scene: a clip's input, or silence for the third.
  const audioSources = [...filterGraph.matchAll(/;(\[\d+:a:0\]|anullsrc)[^;]*(\[a\d+\])/g)].map((match) => [match[1], match[2]]);
  assert.deepEqual(audioSources, [['[2:a:0]', '[a0]'], ['[3:a:0]', '[a1]'], ['anullsrc', '[a2]']]);
});

test('texts go to files, never into the graph', () => {
  const plan = lowerManifest(drawnRenderManifest(), SIZE);
  const paths = { picturePaths: [], fontPath: '/f.otf', textDir: '/t', graphPath: '/g', outputPath: '/o' };
  const { filterGraph, files } = buildFfmpegInvocation(plan, paths);
  assert.ok(!filterGraph.includes('100%'));
  assert.equal(files.find((file) => file.path === '/t/scene-01-002.txt')?.content, "  100% 'q' \\ {x}: a,b;[c]");
});

test('every rectangle is at least a pixel, and rectangles that touch still touch', () => {
  const manifest = drawnRenderManifest();
  const color = '#ffffff';
  manifest.scenes[0]!.drawing!.rectangles = [
    { x: 0.1, y: 0.1, w: 0.00001, h: 0, color },
    { x: 0, y: 0.1, w: 0.3333, h: 0.1003, color },
    { x: 0.3333, y: 0.2003, w: 0.3333, h: 0.1003, color },
  ];
  const source = lowerManifest(manifest, SIZE).scenes[0]!.source;
  assert.ok(source.kind === 'drawing');
  const [thin, first, second] = source.drawing.boxes;
  assert.deepEqual([thin?.width, thin?.height], [1, 1]);
  assert.ok(first !== undefined && second !== undefined);
  assert.deepEqual([first.x + first.width, first.y + first.height], [second.x, second.y]);
});

test('the filters a drawing uses are checked for before an export', () => {
  for (const filter of ['color', 'drawbox', 'drawtext', 'overlay', 'format', 'scale']) {
    assert.ok(REQUIRED_FILTERS.includes(filter), filter);
  }
});

function namesInBackticks(text: string | undefined): (string | undefined)[] {
  return [...(text ?? '').matchAll(/`(\w+)`/g)].map((match) => match[1]).sort();
}

test('the README names every encoder and filter that FFmpeg must have', async () => {
  const readme = await readFile(new URL('../../../../README.md', import.meta.url), 'utf8');
  const forEveryVideo = /built with (`\w+`) and the filters (.*?) \(`sudo/.exec(readme);
  assert.deepEqual(namesInBackticks(forEveryVideo?.[1]), [DEFAULT_ENCODER_SETTINGS.encoder]);
  assert.deepEqual(namesInBackticks(forEveryVideo?.[2]), [...REQUIRED_FILTERS].sort());
  const forSound = /A video with sound also needs the (`\w+`) encoder and the filters (.*?)\. /.exec(readme);
  assert.deepEqual(namesInBackticks(forSound?.[1]), [AUDIO_ENCODER]);
  assert.deepEqual(namesInBackticks(forSound?.[2]), [...REQUIRED_AUDIO_FILTERS].sort());
  const forFaces = /A video that shows the speaker's face also needs the filter (.*?)\. /.exec(readme);
  assert.deepEqual(namesInBackticks(forFaces?.[1]), [...REQUIRED_PRESENTER_FILTERS].sort());
});

test('frameAt hands out the drawing in place of the picture', () => {
  const manifest = drawnRenderManifest();
  assert.equal(frameAt(manifest, 0).picture, null);
  assert.deepEqual(frameAt(manifest, 0).drawing, manifest.scenes[0]?.drawing);
  assert.equal(frameAt(manifest, 60).drawing, null);
});

test('pictures on a drawing are laid over it before the logo, and each file is one input', () => {
  const manifest = threeScenes();
  const page = { picture: { path: 'assets/page.png', sha256: 'e'.repeat(64), width_px: 300, height_px: 200 }, rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 } };
  // The same picture twice on the first scene, and none on the third.
  manifest.scenes[0]!.drawing!.pictures = [page, { ...page, rect: { ...page.rect, x: 0.5 } }];
  const plan = lowerManifest(manifest, SIZE);
  assert.deepEqual(plan.picturePaths, ['assets/b.png', 'assets/page.png', 'assets/logo.png']);
  assert.deepEqual(inputPictures(manifest)[1], { path: 'assets/page.png', sha256: 'e'.repeat(64), place: 'scene scn_01', madeBy: 'brief' });
  const graph = buildFilterGraph(plan, '/f.otf', '/t');
  const expected =
    '[e0_0];[1:v]scale=384:288:flags=bicubic,format=rgba[p0_0];[e0_0][p0_0]overlay=x=128:y=144:format=rgb' +
    '[e0_1];[1:v]scale=384:288:flags=bicubic,format=rgba[p0_1];[e0_1][p0_1]overlay=x=640:y=144:format=rgb' +
    '[d0];[2:v]scale=128:36:flags=bicubic,format=rgba[l0];[d0][l0]overlay=x=1024:y=36:format=rgb,setsar=1';
  assert.ok(graph.includes(expected), graph);
});
