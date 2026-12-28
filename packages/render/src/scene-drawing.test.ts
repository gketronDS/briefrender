// Compiling a deck whose slides are drawn, together with units that have pictures.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDeck } from '../../contracts/src/deck.ts';
import type { Deck } from '../../contracts/src/deck.ts';
import { parseRenderManifest } from '../../contracts/src/render-manifest.ts';
import { parseVideoPlan } from '../../contracts/src/video-plan.ts';
import type { VideoPlan } from '../../contracts/src/video-plan.ts';
import { viewportForBox } from './camera.ts';
import { compileManifest, scenePicturePaths } from './compile-manifest.ts';
import { loadCaptionFontMetrics } from './font-metrics.ts';

const metrics = await loadCaptionFontMetrics();
const LOGO_PATH = 'assets/logo.png';
const SHA = 'e'.repeat(64);

// Unit 1 is drawn, unit 2 has a picture, unit 3 has neither a picture nor elements.
function mixedDeck(): Deck {
  const text = (id: string, role: string, y: number, h: number, words: string) => ({ id, kind: 'text', role, content_hash: '', text: words, bbox: { x: 0.05, y, w: 0.9, h } });
  return parseDeck({
    id: 'deck_1',
    source: { format: 'brief' },
    brand: {
      name: 'b',
      colors: { background: '#101820', text: '#ffffff', accent: '#F2A33A', muted: '#9fb0c3' },
      font_family: 'Inter',
      logo: { sha256: SHA, media_type: 'image/png', path: LOGO_PATH },
    },
    units: [
      { id: 'unit_1', index: 1, kind: 'slide', element_ids: ['h', 'p'] },
      { id: 'unit_2', index: 2, kind: 'slide', element_ids: ['h'], background: { sha256: SHA, media_type: 'image/png', path: 'assets/two.png' } },
      { id: 'unit_3', index: 3, kind: 'slide' },
    ],
    elements: { h: text('h', 'heading', 0.1, 0.17, 'A heading'), p: text('p', 'point', 0.3, 0.13, 'A point') },
  });
}

function planOf(...unitIds: string[]): VideoPlan {
  const scenes = unitIds.map((unitId, index) => ({ id: `scn_0${index + 1}`, source_unit_id: unitId, narration: { text: 'Hello.' }, duration: 1 }));
  return parseVideoPlan({ id: 'plan_1', job_id: 'j', deck_id: 'deck_1', scenes, total_duration: scenes.length });
}

const SIZES = new Map([
  [LOGO_PATH, { width: 300, height: 90 }],
  ['assets/two.png', { width: 1920, height: 1080 }],
]);

function compile(deck: Deck, plan: VideoPlan, pictureSizes = SIZES) {
  return compileManifest({ deck, plan, pictureSizes, metrics, options: { burnedCaptions: true, watermarkText: null } });
}

function readyManifest(deck: Deck, plan: VideoPlan) {
  const result = compile(deck, plan);
  assert.ok(result.status === 'ready', JSON.stringify(result));
  return result.manifest;
}

function messagesOf(deck: Deck, plan: VideoPlan, pictureSizes = SIZES): string[] {
  const result = compile(deck, plan, pictureSizes);
  assert.ok(result.status === 'refused');
  return result.issues.map((issue) => issue.message);
}

test('a unit without a picture becomes a drawing, a unit with one keeps it', () => {
  const manifest = readyManifest(mixedDeck(), planOf('unit_1', 'unit_2'));
  const [drawn, pictured] = manifest.scenes;
  assert.equal(drawn?.picture, undefined);
  assert.deepEqual(drawn?.drawing?.texts.map((text) => text.text), ['A heading', 'A point']);
  assert.equal(drawn?.drawing?.background_color, '#101820');
  assert.deepEqual(drawn?.picture_rect, { x: 0, y: 0, w: 1, h: 1 });
  assert.equal(drawn?.drawing?.logo?.picture.path, LOGO_PATH);
  assert.equal(pictured?.picture?.path, 'assets/two.png');
  assert.equal(pictured?.drawing, undefined);
  assert.deepEqual(manifest.drawing_fonts?.map((font) => font.file_name), ['Inter-Bold.otf', 'Inter-Regular.otf']);
  assert.deepEqual(parseRenderManifest(JSON.parse(JSON.stringify(manifest))), manifest);
});

test('a manifest of pictures only has no drawing fields at all', () => {
  const manifest = readyManifest(mixedDeck(), planOf('unit_2'));
  assert.ok(!('drawing_fonts' in manifest));
  assert.ok(manifest.scenes.every((scene) => !('drawing' in scene)));
});

test('the logo is measured only when a slide is drawn', () => {
  assert.deepEqual(scenePicturePaths(mixedDeck(), planOf('unit_1', 'unit_2', 'unit_1')), ['assets/two.png', LOGO_PATH]);
  assert.deepEqual(scenePicturePaths(mixedDeck(), planOf('unit_2')), ['assets/two.png']);
  const unsafe = mixedDeck();
  unsafe.brand!.logo!.path = '../secret.png';
  assert.deepEqual(scenePicturePaths(unsafe, planOf('unit_1')), []);
});

test('an edited text changes the drawing', () => {
  const deck = mixedDeck();
  deck.elements.p!.text = 'Another point';
  const [scene] = readyManifest(deck, planOf('unit_1')).scenes;
  assert.deepEqual(scene?.drawing?.texts.map((text) => text.text), ['A heading', 'Another point']);
});

test('an edited text that no longer fits is refused, with its scene and element', () => {
  const deck = mixedDeck();
  deck.elements.p!.text = 'many words '.repeat(20);
  assert.deepEqual(messagesOf(deck, planOf('unit_2', 'unit_1')), ['Scene scn_02, point 1 (element "p") needs 5 lines but only 2 fit; shorten it.']);
});

test('a unit with no picture and nothing to draw is refused as before', () => {
  const missing =
    'Scene scn_01 needs the picture of slide unit_3, but deck.json has none; ' +
    'run decompose again without --skip-slide-images, with LibreOffice installed.';
  assert.deepEqual(messagesOf(mixedDeck(), planOf('unit_3')), [missing]);
  const { brand: _brand, ...unbranded } = mixedDeck();
  assert.match(messagesOf(unbranded, planOf('unit_1'))[0] ?? '', /^Scene scn_01 needs the picture of slide unit_1/);
});

test('a brand that cannot be used is reported once, however many scenes need it', () => {
  const plan = planOf('unit_1', 'unit_1');
  const font = mixedDeck();
  font.brand!.font_family = 'Comic\u001b Sans';
  assert.deepEqual(messagesOf(font, plan), ['The brand in deck.json names the font "Comic\\u001b Sans", which slides cannot be drawn with; run the brief step again.']);

  const refusal = /^The logo "assets\/logo.png" is missing, is not a PNG file, or is more than 4000 pixels on a side/;
  for (const sizes of [new Map(), new Map([[LOGO_PATH, { width: 0, height: 5 }]]), new Map([[LOGO_PATH, { width: 4001, height: 5 }]])]) {
    const messages = messagesOf(mixedDeck(), plan, sizes);
    assert.equal(messages.length, 1);
    assert.match(messages[0] ?? '', refusal);
  }
});

test('an element that the unit lists but the deck lacks is refused, not left out', () => {
  const deck = mixedDeck();
  deck.units[0]!.element_ids = ['h', 'toString'];
  assert.deepEqual(messagesOf(deck, planOf('unit_1')), ['Scene scn_01 shows the element "toString", which deck.json does not define.']);
});

test('a slide with far too many elements is one problem, however many of them are undefined', () => {
  const deck = mixedDeck();
  const message = (count: number) => [`Scene scn_01 shows ${count} elements; at most 30 can be drawn on a slide. Remove some from deck.json.`];
  deck.units[0]!.element_ids = Array.from({ length: 20_000 }, (_, index) => `unknown_${index}`);
  assert.deepEqual(messagesOf(deck, planOf('unit_1')), message(20_000));
  deck.units[0]!.element_ids = Array(31).fill('h');
  assert.deepEqual(messagesOf(deck, planOf('unit_1')), message(31));
  deck.units[0]!.element_ids = Array(30).fill('h');
  assert.equal(compile(deck, planOf('unit_1')).status, 'ready');
});

// Unit 1 with a picture beside the heading.
function deckWithPlacedPicture(path = 'assets/page.png'): Deck {
  const deck = mixedDeck();
  const page = { id: 'pic', kind: 'image', role: 'picture', content_hash: SHA, text: 'The page after paying', bbox: { x: 0.05, y: 0.3, w: 0.4, h: 0.5 }, raster: { sha256: SHA, media_type: 'image/png', path } };
  const units = deck.units.map((unit, index) => (index === 0 ? { ...unit, element_ids: ['h', 'pic'] } : unit));
  return parseDeck({ ...deck, units, elements: { ...deck.elements, pic: page } });
}

test('a picture that a slide places is measured, kept in proportion and written to the manifest', () => {
  const deck = deckWithPlacedPicture();
  assert.deepEqual(scenePicturePaths(deck, planOf('unit_1', 'unit_1')), ['assets/page.png', LOGO_PATH]);
  const result = compile(deck, planOf('unit_1'), new Map([...SIZES, ['assets/page.png', { width: 1000, height: 500 }]]));
  assert.ok(result.status === 'ready', JSON.stringify(result));
  const { drawing } = result.manifest.scenes[0]!;
  const [placed] = drawing?.pictures ?? [];
  assert.equal(drawing?.pictures?.length, 1);
  assert.deepEqual(placed?.picture, { path: 'assets/page.png', sha256: SHA, width_px: 1000, height_px: 500 });
  const { w = 0, h = 1 } = placed?.rect ?? {};
  assert.ok(Math.abs((w * 1920) / (h * 1080) - 2) < 0.01);
});

test('a placed picture that is missing or lies outside the folder is refused, not left out', () => {
  assert.match(messagesOf(deckWithPlacedPicture(), planOf('unit_1')).join(), /scn_01/);
  assert.deepEqual(scenePicturePaths(deckWithPlacedPicture('../page.png'), planOf('unit_1')), [LOGO_PATH]);
  assert.notDeepEqual(messagesOf(deckWithPlacedPicture('../page.png'), planOf('unit_1')), []);
});

test('the camera of a slide with no placed picture is the same as before', () => {
  const plan = planOf('unit_1');
  const low = { x: 0.05, y: 0.3, w: 0.39, h: 0.5 };
  plan.scenes[0]!.focus_order = [{ kind: 'zoom_in', element_id: 'p', bbox: low, start: 0, duration: 0.5 }];
  const zoomOf = (deck: Deck) => {
    const result = compile(deck, plan, new Map([...SIZES, ['assets/page.png', { width: 1000, height: 500 }]]));
    assert.ok(result.status === 'ready', JSON.stringify(result));
    return Math.max(...result.manifest.scenes[0]!.camera.segments.map((segment) => segment.to.zoom));
  };
  assert.equal(zoomOf(mixedDeck()), viewportForBox(low).zoom);
  assert.ok(zoomOf(deckWithPlacedPicture()) < viewportForBox(low).zoom);
});
