import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseBrief } from '../../../contracts/src/brief.ts';
import type { Fact } from '../../../contracts/src/brief.ts';
import { DeckBrandSchema, VisualElementSchema } from '../../../contracts/src/deck.ts';
import type { VisualElement } from '../../../contracts/src/deck.ts';
import type { SlideDrawing } from '../../../contracts/src/render-manifest.ts';
import { sampleRenderManifest } from '../../../contracts/src/testing/sample-render-manifest.ts';
import { CAPTION_STYLE } from '../captions.ts';
import { captionLayout } from '../frame-at.ts';
import { drawUnit, frameRect } from './draw-unit.ts';
import type { DrawProblem } from './draw-unit.ts';
import { CONTENT_BOTTOM, LABEL_STYLE, layOutSlide, SLIDE_HEIGHT_PT, SLIDE_WIDTH_PT } from './layout.ts';
import type { PlacedElement } from './layout.ts';
import { breakLines, findFace, supportedFamilies, undrawableCharacters } from './text-fit.ts';

const brand = DeckBrandSchema.parse({
  name: 'b',
  colors: { background: '#FFFFFF', text: '#17202A', accent: '#1F5FBF', muted: '#5D6975' },
  font_family: 'Liberation Sans',
});

// A picture as wide as a laptop's screen, a phone's, and a strip nobody could read.
const SIZES = new Map([
  ['wide.png', { width: 1600, height: 900 }],
  ['phone.png', { width: 1170, height: 2532 }],
  ['strip.png', { width: 4000, height: 10 }],
  ['huge.png', { width: 4001, height: 900 }],
]);

function labelOf(placed: PlacedElement): string | undefined {
  if (placed.role === 'side_code') {
    return placed.label;
  }
  return placed.role === 'code' ? placed.language : undefined;
}

function elementOf(placed: PlacedElement, index: number): VisualElement {
  const content =
    placed.role === 'chart'
      ? { native_chart: { categories: placed.chart.categories, series: [{ values: placed.chart.values }], y_axis: placed.chart.unit === null ? undefined : { label: placed.chart.unit } } }
      : { text: placed.text, code_language: labelOf(placed), raster: placed.role === 'picture' ? { sha256: 'a'.repeat(64), media_type: 'image/png', path: placed.briefPath } : null };
  return VisualElementSchema.parse({ id: `el_1_${index + 1}`, kind: 'text', role: placed.role, bbox: frameRect(placed.box), content_hash: '', ...content });
}

// The elements of a brief's one slide.
function elementsOf(slide: unknown, subtitle?: string, fontFamily = brand.font_family): VisualElement[] {
  const fact = { id: 'f1', statement: 's', source: { kind: 'statement', by: 'x' } };
  const file = { id: 'f2', statement: 's', source: { kind: 'file', path: `src/${'long-name-'.repeat(5)}.ts`, lines: [1000, 1013] } };
  const parsed = parseBrief({ schema_version: 1, title: 'T', facts: [fact, file], slides: [slide] });
  assert.ok(parsed.status === 'valid', JSON.stringify(parsed));
  return layOutSlide(parsed.brief.slides[0]!, subtitle, fontFamily, parsed.brief.facts).map(elementOf);
}

function drawn(elements: VisualElement[], usedBrand = brand): SlideDrawing {
  const result = drawUnit(elements, usedBrand, SIZES);
  assert.ok(result.status === 'drawn', JSON.stringify(result));
  return result.drawing;
}

function problemsOf(elements: VisualElement[]): DrawProblem[] {
  const result = drawUnit(elements, brand, SIZES);
  assert.ok(result.status === 'refused');
  return result.problems;
}

const cite = { fact_ids: ['f1'] };
const NINETY = 'Reviewers now see the failing check first, so most changes were merged on the day opened..';
const SEVENTY = 'What the platform team delivered this week and what comes after it all';
const CHART = { kind: 'chart', heading: SEVENTY, chart: { categories: ['a', 'b', 'c'], values: [10, 5, 0], unit: 'days', ...cite } };
const POINTS = { kind: 'points', heading: SEVENTY, kicker: 'Done', points: Array(3).fill({ text: NINETY, ...cite }) };
const CODE = { kind: 'code', heading: SEVENTY, code: { text: Array(12).fill('W'.repeat(80)).join('\n'), language: 'sh', ...cite } };
const SIDE_CODE = { text: Array(14).fill('W'.repeat(56)).join('\n'), fact_ids: ['f2'] };
const beside = (path: string) => ({ kind: 'code_beside_picture', heading: SEVENTY, kicker: 'How', picture: { path, shows: NINETY.slice(0, 80), ...cite }, code: SIDE_CODE });
const EVERY_KIND = [
  { kind: 'title', heading: SEVENTY, kicker: 'Week 12' },
  POINTS,
  CHART,
  CODE,
  { kind: 'closing', heading: SEVENTY, points: [{ text: NINETY, ...cite }] },
  { kind: 'closing', heading: SEVENTY },
  beside('wide.png'),
  beside('phone.png'),
];

test('each text is drawn in reading order, broken into lines', () => {
  const lines = drawn(elementsOf(EVERY_KIND[0], 'Subtitle')).texts.map((text) => text.text);
  assert.deepEqual(lines, ['Week 12', 'What the platform team delivered', 'this week and what comes after it', 'all', 'Subtitle']);
  assert.deepEqual(drawn(elementsOf(CHART)).texts.slice(2).map((text) => text.text), ['days', '10', 'a', '5', 'b', '0', 'c']);
});

// The highest point a caption can reach: the top of the band behind a cue with as many lines
// as the video's caption style allows, from the renderer's own layout.
function highestCaptionTop(): number {
  const manifest = sampleRenderManifest();
  manifest.captions.style = CAPTION_STYLE;
  const cue = manifest.captions.cues[0]!;
  return captionLayout(manifest, { ...cue, lines: Array(CAPTION_STYLE.max_lines).fill(cue.lines[0]) }).band.y;
}

test('the longest texts of every kind of slide fit in every font, above the captions', () => {
  assert.equal(SEVENTY.length, 70);
  assert.equal(NINETY.length, 90);
  assert.ok(CONTENT_BOTTOM / SLIDE_HEIGHT_PT <= highestCaptionTop());
  for (const family of supportedFamilies()) {
    for (const slide of EVERY_KIND) {
      const drawing = drawn(elementsOf(slide, 'Subtitle '.repeat(13).trim(), family), { ...brand, font_family: family });
      for (const text of drawing.texts) {
        // A quarter of the size is more than any of the fonts reaches below its baseline.
        const bottom = text.baseline_y + text.font_size * 0.25;
        assert.ok(bottom <= CONTENT_BOTTOM / SLIDE_HEIGHT_PT, `${family}: ${text.text} ends at ${bottom}`);
      }
      for (const rectangle of drawing.rectangles) {
        assert.ok(rectangle.y + rectangle.h <= CONTENT_BOTTOM / SLIDE_HEIGHT_PT + 1e-6);
      }
    }
  }
});

test('bar heights are in proportion to the values, on one baseline, and a zero is still a visible line', () => {
  const [ten, five, zero] = drawn(elementsOf(CHART)).rectangles;
  assert.ok(ten && five && zero);
  const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 3e-6, `${actual} is not ${expected}`);
  near(ten.h, five.h * 2);
  near(zero.h, 1 / SLIDE_HEIGHT_PT);
  near(ten.y + ten.h, five.y + five.h);
  near(ten.y + ten.h, zero.y + zero.h);
});

test('a chart of zeros has no division by zero', () => {
  const zeros = { kind: 'chart', heading: 'x', chart: { categories: ['a', 'b'], values: [0, 0], ...cite } };
  assert.ok(drawn(elementsOf(zeros)).rectangles.every((bar) => Number.isFinite(bar.y) && bar.h > 0));
});

test('code keeps its spaces and its empty lines, in the code font', () => {
  const code = { kind: 'code', heading: 'x', code: { text: 'if a:\n\n    b  c', ...cite } };
  const [, first, second] = drawn(elementsOf(code)).texts;
  assert.ok(first && second);
  assert.deepEqual([first.text, second.text], ['if a:', '    b  c']);
  assert.equal(first.font_file, 'LiberationMono-Regular.ttf');
  // Two lines further down: the empty one takes its place.
  assert.ok(Math.abs((second.baseline_y - first.baseline_y) * SLIDE_HEIGHT_PT - 2 * 1.2 * 16) < 0.01);
});

test('an edited text is what is drawn; one that no longer fits is refused by name, never shrunk', () => {
  const elements = elementsOf(POINTS);
  elements[3]!.text = 'Short now';
  assert.ok(drawn(elements).texts.some((text) => text.text === 'Short now'));

  elements[3]!.text = `${NINETY} ${NINETY}`;
  elements[4]!.text = 'W'.repeat(90);
  assert.deepEqual(problemsOf(elements), [
    { code: 'text_does_not_fit', elementId: 'el_1_4', name: 'point 2', problem: 'needs 3 lines but only 2 fit; shorten it.' },
    { code: 'text_does_not_fit', elementId: 'el_1_5', name: 'point 3', problem: 'holds a word that is wider than its box; shorten or split it.' },
  ]);
});

test('code that is too wide or too long is refused, not wrapped', () => {
  const elements = elementsOf(CODE);
  elements[1]!.text = 'a '.repeat(70);
  assert.equal(problemsOf(elements)[0]?.problem, 'has a line that is wider than its box; break it.');
  elements[1]!.text = Array(13).fill('a').join('\n');
  assert.equal(problemsOf(elements)[0]?.problem, 'needs 13 lines but only 12 fit; shorten it.');
});

test('characters the font cannot draw are refused by name', () => {
  const problemWith = (text: string) => {
    const elements = elementsOf({ kind: 'title', heading: 'x' });
    elements[0]!.text = text;
    return problemsOf(elements)[0]?.problem ?? '';
  };
  assert.match(problemWith('Ship it 🚀'), /^uses characters that Liberation Sans cannot draw: U\+1F680 🚀/);
  assert.equal(problemWith('a\u200f\u001b\tb'), 'uses characters that Liberation Sans cannot draw: U+200F, U+001B, U+0009; remove or replace them.');
  assert.match(problemWith('一二三四五六七八九十百千'), /U\+5341 十 and 2 more; remove/);
});

test('an element that cannot be drawn is refused, never left out', () => {
  const cases: [change: (element: VisualElement) => void, problem: RegExp][] = [
    [(element) => (element.role = 'video\u001b'), /^has the role "video\\u001b", which cannot be drawn\.$/],
    [(element) => (element.role = 'toString'), /^has the role "toString", which cannot be drawn\.$/],
    [(element) => (element.role = undefined), /^has the role "", which/],
    [(element) => (element.text = ' \n'), /^has no text;/],
    [(element) => (element.text = null), /^has no text;/],
    [(element) => (element.text = 'a '.repeat(1_001)), /^is longer than 2000 characters;/],
    [(element) => (element.bbox.x = 0.5), /^has a box that is not inside the slide\.$/],
    [(element) => (element.bbox.h = 0), /^has a box that is not inside/],
    [(element) => (element.bbox.h = 0.01), /^needs 3 lines but only 0 fit/],
    [(element) => (element.role = 'chart'), /^has no chart data that can be drawn/],
  ];
  for (const [change, problem] of cases) {
    const elements = elementsOf(EVERY_KIND[5]);
    change(elements[0]!);
    assert.match(problemsOf(elements)[0]?.problem ?? '', problem);
  }
  const chart = elementsOf(CHART);
  chart[1]!.bbox.h = 0.2;
  assert.equal(problemsOf(chart)[0]?.problem, 'has a box that is too low for a chart.');
});

test('a slide with far too many lines is refused', () => {
  const code = elementsOf(CODE)[1]!;
  assert.match(problemsOf(Array(12).fill(code))[0]?.problem ?? '', /more on the slide than can be drawn/);
});

test('colours reach the drawing in the one form the manifest takes', () => {
  const { background_color, texts, rectangles } = drawn(elementsOf(CODE));
  assert.deepEqual([background_color, texts[0]?.color, rectangles[0]?.color], ['#ffffff', '#17202a', '#e8eaec']);
});

test('a picture keeps its proportions and stays on its own side of the code', () => {
  for (const [path, size] of [['wide.png', SIZES.get('wide.png')], ['phone.png', SIZES.get('phone.png')]] as const) {
    const drawing = drawn(elementsOf(beside(path)));
    const placed = drawing.pictures?.[0];
    const codePanel = drawing.rectangles.at(-1);
    assert.ok(size && placed && codePanel);
    assert.equal(placed.picture.path, path);
    const shownRatio = (placed.rect.w * SLIDE_WIDTH_PT) / (placed.rect.h * SLIDE_HEIGHT_PT);
    assert.ok(Math.abs(shownRatio - size.width / size.height) < 0.001);
    assert.ok(placed.rect.x + placed.rect.w < codePanel.x);
    // The file's name is 53 characters long; its end is shown.
    assert.ok(drawing.texts.some(({ text }) => /^\.\.\..*-long-name-long-name-\.ts, lines 1000 to 1013$/.test(text)));
  }
});

test('a picture that is missing, unsafe, too large or a mere strip is refused', () => {
  const problemFor = (change: (element: VisualElement) => void) => {
    const elements = elementsOf(beside('wide.png'));
    change(elements[2]!);
    return problemsOf(elements)[0]?.problem ?? '';
  };
  assert.match(problemFor((element) => (element.raster = null)), /^is missing, is not a PNG file/);
  assert.match(problemFor((element) => (element.raster!.path = '../wide.png')), /^is missing/);
  assert.match(problemFor((element) => (element.raster!.path = 'huge.png')), /more than 4000 pixels/);
  assert.match(problemFor((element) => (element.raster!.sha256 = 'x')), /^is missing/);
  assert.match(problemFor((element) => (element.raster!.path = 'strip.png')), /^is too long and narrow/);
});

test('a drawing without placed pictures has no such field', () => {
  assert.ok(!('pictures' in drawn(elementsOf(CODE))));
});

test('any file name gives a label of one line, in every font', () => {
  const names = ['ARCHITECTURE_DECISION_RECORD_MAIN.MD', `${'W'.repeat(60)}.ts`, '\u6ce8\u6587.ts', '\u{1f600}.ts', 'my long file name with many spaces in it for a test.ts', 'a'.repeat(200)];
  for (const family of supportedFamilies()) {
    for (const name of names) {
      const facts: Fact[] = [{ id: 'f1', statement: 'x', source: { kind: 'file', path: `src/${name}`, lines: [1000, 1100] } }];
      const picture = { path: 'a.png', shows: 'x', fact_ids: ['f1'] };
      const placed = layOutSlide({ kind: 'code_beside_picture', heading: 'H', picture, code: { text: 'x', fact_ids: ['f1'] } }, undefined, family, facts);
      const code = placed.find((one) => one.role === 'side_code');
      assert.ok(code?.role === 'side_code');
      assert.match(code.label, /, lines 1000 to 1100$/);
      assert.deepEqual(undrawableCharacters(code.label, findFace(family, 'regular')), []);
      const width = { face: findFace(family, 'regular'), sizePt: LABEL_STYLE.sizePt, widthPt: code.box.width };
      assert.equal(breakLines(code.label, width)?.length, 1, `${family} ${name}`);
    }
  }
});
