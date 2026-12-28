// From a brief to a video, by the commands a person runs: `brief`, `plan --stand-in` (free, no
// network) and `render`. The rendered frames are checked pixel by pixel.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chartValueText } from '../../../packages/contracts/src/drawn-deck.ts';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { parseRenderManifest } from '../../../packages/contracts/src/render-manifest.ts';
import type { ManifestScene, RenderManifest } from '../../../packages/contracts/src/render-manifest.ts';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { compileManifest } from '../../../packages/render/src/compile-manifest.ts';
import { loadCaptionFontMetrics } from '../../../packages/render/src/font-metrics.ts';
import { fixtureDeckPath } from '../../media-executor/src/testing/fixture-decks.ts';
import { decodeVideoFrame, inkBounds, isInk, pixelAt } from '../../media-executor/src/testing/frame-pixels.ts';
import { assertFfmpegInstalled } from '../../media-executor/src/testing/markers.ts';
import { pngOf } from '../../media-executor/src/testing/png.ts';
import type { Pixels } from '../../media-executor/src/testing/png.ts';
import { annotateDeck } from '../../orchestrator/director/annotate.ts';
import { createFreeStandInGateway } from '../../orchestrator/director/free-stand-in.ts';
import { defaultPlanSettings } from '../../orchestrator/director/plan-settings.ts';
import { runBriefCommand } from './brief-command.ts';
import { runCli } from './cli.ts';
import { runPlanCommand } from './plan-command.ts';
import { runRenderCommand } from './render-command.ts';

await assertFfmpegInstalled();

const SAMPLES = fileURLToPath(new URL('../../media-executor/src/brief-deck/samples/', import.meta.url));
const EVERY_KIND = join(SAMPLES, 'every-slide-kind.brief.json');
const WEEK = join(SAMPLES, 'week-of-pull-requests.brief.json');
const SIZE = { width: 1280, height: 720 };
const scratch = await mkdtemp(join(tmpdir(), 'brief-to-video-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

function captureIo() {
  const captured = { stdout: '', stderr: '' };
  const io = {
    stdout: { write: (text: string) => (captured.stdout += text) },
    stderr: { write: (text: string) => (captured.stderr += text) },
  };
  return { captured, io };
}

let folderCount = 0;
async function makeJob(briefPath: string, brandPath?: string): Promise<string> {
  folderCount += 1;
  const folder = join(scratch, `job-${folderCount}`);
  const { captured, io } = captureIo();
  const brandArguments = brandPath === undefined ? [] : ['--brand', brandPath];
  assert.equal(await runBriefCommand([briefPath, '--out', folder, ...brandArguments], io), 0, captured.stderr);
  return folder;
}

async function plan(folder: string, mode: '--stand-in' | '--preview' = '--stand-in') {
  const { captured, io } = captureIo();
  const noNetwork = async () => {
    throw new Error('this test must not send any request');
  };
  assert.equal(await runPlanCommand(['plan', folder, mode], io, { env: {}, fetch: noNetwork }), 0, captured.stderr);
  return captured;
}

async function render(folder: string, ...options: string[]) {
  const { captured, io } = captureIo();
  const exitCode = await runRenderCommand([folder, '--size', '720p', ...options], io);
  return { exitCode, ...captured };
}

const readDeck = async (folder: string): Promise<Deck> => parseDeck(JSON.parse(await readFile(join(folder, 'deck.json'), 'utf8')));
const readPlan = async (folder: string): Promise<VideoPlan> => parseVideoPlan(JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8')));
const readManifest = async (folder: string): Promise<RenderManifest> => parseRenderManifest(JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8')));

async function editDeck(folder: string, edit: (deck: Deck) => void): Promise<void> {
  const raw = JSON.parse(await readFile(join(folder, 'deck.json'), 'utf8')) as Deck;
  edit(raw);
  await writeFile(join(folder, 'deck.json'), JSON.stringify(raw));
}

// A few still frames a scene and no narration, so a real render takes a second or two.
async function shortenPlan(folder: string): Promise<void> {
  const written = await readPlan(folder);
  for (const scene of written.scenes) {
    Object.assign(scene, { duration: 0.1, focus_order: [] });
    scene.narration.text = '';
  }
  await writeFile(join(folder, 'plan.json'), JSON.stringify(written));
}

async function renderedJob(briefPath: string, brandPath?: string): Promise<{ folder: string; manifest: RenderManifest }> {
  const folder = await makeJob(briefPath, brandPath);
  await plan(folder);
  await shortenPlan(folder);
  const run = await render(folder);
  assert.equal(run.exitCode, 0, run.stderr);
  return { folder, manifest: await readManifest(folder) };
}

const nightBrand = join(scratch, 'brand.json');
await writeFile(join(scratch, 'logo.png'), pngOf(300, 90));
const nightShift = JSON.parse(await readFile(join(SAMPLES, 'night-shift.brand.json'), 'utf8'));
await writeFile(nightBrand, JSON.stringify({ ...nightShift, logo: 'logo.png' }));

// --- pixels ---------------------------------------------------------------------------------

function pixelArea(rect: { x: number; y: number; w: number; h: number }, margin = 0) {
  const left = Math.max(Math.round(rect.x * SIZE.width) - margin, 0);
  const top = Math.max(Math.round(rect.y * SIZE.height) - margin, 0);
  const right = Math.min(Math.round((rect.x + rect.w) * SIZE.width) + margin, SIZE.width);
  const bottom = Math.min(Math.round((rect.y + rect.h) * SIZE.height) + margin, SIZE.height);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

// Pixels that are not the background and lie in none of the areas.
function strayPixels(frame: Pixels, background: string, areas: ReturnType<typeof pixelArea>[]): number {
  let stray = 0;
  for (let y = 0; y < SIZE.height; y += 1) {
    const onRow = areas.filter((area) => y >= area.y && y < area.y + area.height);
    for (let x = 0; x < SIZE.width; x += 1) {
      const isInside = onRow.some((area) => x >= area.x && x < area.x + area.width);
      if (!isInside && isInk(pixelAt(frame, x, y), background)) {
        stray += 1;
      }
    }
  }
  return stray;
}

const drawingOf = (scene: ManifestScene) => {
  assert.ok(scene.drawing !== undefined && scene.picture === undefined);
  return scene.drawing;
};

for (const [name, brandPath] of [['default', undefined], ['night-shift', nightBrand]] as const) {
  test(`every kind of slide is drawn inside its boxes, above the captions, with the ${name} brand`, async () => {
    const { folder, manifest } = await renderedJob(EVERY_KIND, brandPath);
    const deck = await readDeck(folder);
    assert.equal(manifest.scenes.length, 7);
    for (const scene of manifest.scenes) {
      const drawing = drawingOf(scene);
      const frame = await decodeVideoFrame(join(folder, 'video.mp4'), SIZE, scene.first_frame + 1);
      const unit = deck.units.find((candidate) => candidate.id === scene.source_unit_id);
      const elementAreas = (unit?.element_ids ?? []).map((id) => pixelArea(deck.elements[id]!.bbox, 4));
      const rectangleAreas = drawing.rectangles.map((rectangle) => pixelArea(rectangle, 2));
      const logoAreas = drawing.logo === null ? [] : [pixelArea(drawing.logo.rect, 2)];
      assert.equal(strayPixels(frame, drawing.background_color, [...elementAreas, ...rectangleAreas, ...logoAreas]), 0, scene.id);
      for (const area of [...elementAreas, ...logoAreas]) {
        assert.ok(inkBounds(frame, drawing.background_color, area) !== null, `${scene.id}: something is drawn in each box`);
      }
      const captionArea = { x: 0, y: SIZE.height * 0.8 + 4, width: SIZE.width, height: SIZE.height * 0.2 - 4 };
      assert.equal(inkBounds(frame, drawing.background_color, captionArea), null, `${scene.id}: the caption area is empty`);
    }
  });
}

test('a picture beside code is drawn in its box, with the code as sharp text next to it', async () => {
  const { folder, manifest } = await renderedJob(join(SAMPLES, 'code-beside-picture.brief.json'), nightBrand);
  const scene = manifest.scenes[1]!;
  const drawing = drawingOf(scene);
  const frame = await decodeVideoFrame(join(folder, 'video.mp4'), SIZE, scene.first_frame + 1);
  const picture = pixelArea(drawing.pictures![0]!.rect);
  // The green bar (#0b3d2e) at the top of the sample picture.
  const [red = 0, green = 0, blue = 0] = pixelAt(frame, picture.x + picture.width - 20, picture.y + 8);
  assert.ok(Math.abs(red - 0x0b) < 12 && Math.abs(green - 0x3d) < 12 && Math.abs(blue - 0x2e) < 12, String([red, green, blue]));
  assert.ok(drawing.texts.some(({ text }) => text === 'const key = `order-${order.id}`;'));
  const captionArea = { x: 0, y: SIZE.height * 0.8 + 4, width: SIZE.width, height: SIZE.height * 0.2 - 4 };
  assert.equal(inkBounds(frame, drawing.background_color, captionArea), null);
});

test('the bars of a chart have the heights of its values, in the accent colour', async () => {
  const { folder, manifest } = await renderedJob(WEEK);
  const scene = manifest.scenes[2]!;
  const frame = await decodeVideoFrame(join(folder, 'video.mp4'), SIZE, scene.first_frame + 1);
  const heights = drawingOf(scene).rectangles.map((bar) => {
    const area = pixelArea(bar);
    const column = Array.from({ length: SIZE.height }, (_, y) => pixelAt(frame, area.x + 5, y));
    // The default accent is #1F5FBF.
    return column.filter(([red = 0, green = 0, blue = 0]) => Math.abs(red - 0x1f) < 12 && Math.abs(green - 0x5f) < 12 && Math.abs(blue - 0xbf) < 12).length;
  });
  assert.ok(heights[0]! > 150);
  assert.ok(Math.abs(heights[1]! / heights[0]! - 95 / 480) < 0.02, String(heights));
});

test('hostile text in every field is drawn as text', async () => {
  const hostile = "%{pts} \\n ':[x],;=@";
  const cite = { fact_ids: ['f1'] };
  const content = {
    schema_version: 1,
    title: hostile,
    subtitle: hostile,
    facts: [{ id: 'f1', statement: hostile, value: hostile, source: { kind: 'statement', by: hostile } }],
    slides: [
      { kind: 'title', heading: hostile, kicker: hostile },
      { kind: 'points', heading: hostile, kicker: hostile, points: [{ text: hostile, ...cite }] },
      { kind: 'chart', heading: hostile, chart: { categories: [hostile, '-1'], values: [1, 2], unit: "%{n}':[v]", ...cite } },
      { kind: 'code', heading: hostile, code: { text: `  ${hostile}\n\\\n%`, language: "'; %{e}", ...cite } },
    ],
  };
  const briefPath = join(scratch, "a 'b' [c],;%d.json");
  await writeFile(briefPath, JSON.stringify(content));
  const { folder, manifest } = await renderedJob(briefPath);
  const codeTexts = drawingOf(manifest.scenes[3]!).texts.map((text) => text.text);
  assert.deepEqual(codeTexts, [hostile, "'; %{e}", `  ${hostile}`, '\\', '%']);
  const point = drawingOf(manifest.scenes[1]!).texts[2]!;
  const frame = await decodeVideoFrame(join(folder, 'video.mp4'), SIZE, manifest.scenes[1]!.first_frame + 1);
  const ink = inkBounds(frame, '#ffffff', { x: Math.round(point.x * SIZE.width), y: 210, width: 900, height: 60 });
  // 23 characters at 37 px; a template that was expanded or cut would have another width.
  assert.ok(ink !== null && ink.right - ink.left > 230 && ink.right - ink.left < 400, JSON.stringify(ink));
});

test('an edit of deck.json shows in the video; one that does not fit is refused and the video stays', async () => {
  const { folder } = await renderedJob(WEEK);
  await editDeck(folder, (deck) => {
    deck.elements.el_2_3!.text = 'Five were merged';
    (deck.elements.el_3_3!.native_chart as { series: { values: number[] }[] }).series[0]!.values = [100, 50];
  });
  assert.equal((await render(folder)).exitCode, 0);
  const { scenes } = await readManifest(folder);
  assert.ok(drawingOf(scenes[1]!).texts.some((text) => text.text === 'Five were merged'));
  const [first, second] = drawingOf(scenes[2]!).rectangles;
  assert.ok(Math.abs(second!.h / first!.h - 0.5) < 1e-4);

  const before = await readFile(join(folder, 'video.mp4'));
  await editDeck(folder, (deck) => (deck.elements.el_2_3!.text = 'far too many words '.repeat(9)));
  const refused = await render(folder);
  assert.equal(refused.exitCode, 1);
  assert.match(refused.stderr, /^Cannot render: 1 problem.*\n {2}Scene scn_02, point 1 \(element "el_2_3"\) needs \d lines but only 2 fit; shorten it\.\n$/);
  assert.deepEqual(await readFile(join(folder, 'video.mp4')), before);
});

// --- the plan -------------------------------------------------------------------------------

test('a stand-in plan compiles with burned-in captions, with facts and without', async () => {
  const folder = await makeJob(EVERY_KIND);
  await plan(folder);
  const planWithFacts = await readPlan(folder);
  // The title slide shows no fact, so the stand-in has nothing to cite there and says nothing.
  assert.deepEqual(
    planWithFacts.scenes.map((scene) => scene.narration.text !== ''),
    planWithFacts.scenes.map((scene) => scene.narration.evidence_refs.length > 0),
  );
  assert.ok(planWithFacts.scenes.slice(1, 4).every((scene) => scene.narration.text !== ''));
  // Without citations fewer things are evidence, so the narration reads other texts.
  await editDeck(folder, (deck) => Object.values(deck.elements).forEach((element) => delete element.fact_ids));
  await plan(folder);
  const metrics = await loadCaptionFontMetrics();
  for (const planToCompile of [planWithFacts, await readPlan(folder)]) {
    const input = { deck: await readDeck(folder), plan: planToCompile, pictureSizes: new Map(), metrics, options: { burnedCaptions: true, watermarkText: null } };
    const compiled = compileManifest(input);
    assert.ok(compiled.status === 'ready', JSON.stringify(compiled));
  }
});

test('every slide that shows a fact cites evidence; the title slide shows none', async () => {
  const folder = await makeJob(WEEK);
  assert.equal((await plan(folder)).stderr, '');
  const counts = (await readPlan(folder)).scenes.map((scene) => scene.narration.evidence_refs.length);
  assert.equal(counts[0], 0);
  assert.ok(counts.slice(1).every((count) => count > 0), String(counts));
});

test('the preview counts what the facts change, so its digest differs without them', async () => {
  const folder = await makeJob(WEEK);
  const digest = async () => /^Digest: .*$/m.exec((await plan(folder, '--preview')).stdout)?.[0];
  const withFacts = await digest();
  await editDeck(folder, (deck) => Object.values(deck.elements).forEach((element) => delete element.fact_ids));
  const withoutFacts = await digest();
  assert.ok(withFacts !== undefined && withoutFacts !== undefined && withFacts !== withoutFacts);
});

test('a chart brings its unit, every category and every value as evidence, and nothing the slide does not show', async () => {
  const folder = await makeJob(EVERY_KIND);
  const deck = await readDeck(folder);
  const settings = defaultPlanSettings(deck);
  const annotated = await annotateDeck(deck, createFreeStandInGateway(), settings.annotate, settings.factBackedElementIds);
  const chart = annotated.elements.el_3_3!;
  const evidence = chart.evidence.map((span) => span.text);
  const content = JSON.parse(await readFile(EVERY_KIND, 'utf8')).slides[2].chart;
  assert.deepEqual(evidence, [content.unit, ...content.categories, ...content.values.map(chartValueText)]);

  // Whatever may be cited is drawn: the fact's own statement, for one, is on no slide.
  const statement = 'This brief exercises the layout';
  for (const element of Object.values(annotated.elements)) {
    assert.ok(element.evidence.every((span) => !span.text.includes(statement)));
  }
  assert.deepEqual(annotated.elements.el_4_3!.evidence.map((span) => span.text), ['Any language at all!', deck.elements.el_4_3!.text]);
});

test('a citation of a fact that the deck does not define is ignored, and said', async () => {
  const folder = await makeJob(WEEK);
  await editDeck(folder, (deck) => (deck.elements.el_2_3!.fact_ids = Array(7).fill('f_gone\u001b')));
  const { stderr } = await plan(folder);
  assert.equal(stderr.split('\n')[0], 'Ignored a citation: Element "el_2_3" cites the fact "f_gone\\u001b", which deck.json does not define.');
  assert.ok(stderr.endsWith('Ignored 2 more citations.\n'));
  assert.equal(stderr.split('\n').length, 7);
});

test('a .pptx deck with pictures goes the way it always did', async () => {
  const folder = join(scratch, 'pptx-job');
  await mkdir(folder);
  const { captured, io } = captureIo();
  assert.equal(await runCli(['decompose', fixtureDeckPath('charts'), '--out', folder], io), 0, captured.stderr);
  await plan(folder);
  await shortenPlan(folder);
  const run = await render(folder);
  assert.equal(run.exitCode, 0, run.stderr);
  const manifest = await readManifest(folder);
  assert.ok(manifest.scenes.every((scene) => scene.picture !== undefined && scene.drawing === undefined));
  assert.equal(manifest.drawing_fonts, undefined);
});
