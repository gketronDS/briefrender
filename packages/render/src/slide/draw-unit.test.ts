import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseBrief } from '../../../contracts/src/brief.ts';
import { DeckBrandSchema, VisualElementSchema } from '../../../contracts/src/deck.ts';
import type { VisualElement } from '../../../contracts/src/deck.ts';
import type { SlideDrawing } from '../../../contracts/src/render-manifest.ts';
import { sampleRenderManifest } from '../../../contracts/src/testing/sample-render-manifest.ts';
import { CAPTION_STYLE } from '../captions.ts';
import { captionLayout } from '../frame-at.ts';
import { drawUnit, frameRect } from './draw-unit.ts';
import type { DrawProblem } from './draw-unit.ts';
import { CONTENT_BOTTOM, layOutSlide, SLIDE_HEIGHT_PT } from './layout.ts';
import type { PlacedElement } from './layout.ts';
import { supportedFamilies } from './text-fit.ts';

const brand = DeckBrandSchema.parse({
  name: 'b',
  colors: { background: '#FFFFFF', text: '#17202A', accent: '#1F5FBF', muted: '#5D6975' },
  font_family: 'Liberation Sans',
});

function elementOf(placed: PlacedElement, index: number): VisualElement {
  const content =
    placed.role === 'chart'
      ? { native_chart: { categories: placed.chart.categories, series: [{ values: placed.chart.values }], y_axis: placed.chart.unit === null ? undefined : { label: placed.chart.unit } } }
      : { text: placed.text, code_language: placed.role === 'code' ? placed.language : undefined };
  return VisualElementSchema.parse({ id: `el_1_${index + 1}`, kind: 'text', role: placed.role, bbox: frameRect(placed.box), content_hash: '', ...content });
}

// The elements of a brief's one slide.
function elementsOf(slide: unknown, subtitle?: string, fontFamily = brand.font_family): VisualElement[] {
  const fact = { id: 'f1', statement: 's', source: { kind: 'statement', by: 'x' } };
  const parsed = parseBrief({ schema_version: 1, title: 'T', facts: [fact], slides: [slide] });
  assert.ok(parsed.status === 'valid', JSON.stringify(parsed));
  return layOutSlide(parsed.brief.slides[0]!, subtitle, fontFamily).map(elementOf);
}

function drawn(elements: VisualElement[], usedBrand = brand): SlideDrawing {
  const result = drawUnit(elements, usedBrand);
  assert.ok(result.status === 'drawn', JSON.stringify(result));
  return result.drawing;
}

function problemsOf(elements: VisualElement[]): DrawProblem[] {
  const result = drawUnit(elements, brand);
  assert.ok(result.status === 'refused');
  return result.problems;
}

const cite = { fact_ids: ['f1'] };
const NINETY = 'Reviewers now see the failing check first, so most changes were merged on the day opened..';
const SEVENTY = 'What the platform team delivered this week and what comes after it all';
const CHART = { kind: 'chart', heading: SEVENTY, chart: { categories: ['a', 'b', 'c'], values: [10, 5, 0], unit: 'days', ...cite } };
const POINTS = { kind: 'points', heading: SEVENTY, kicker: 'Done', points: Array(3).fill({ text: NINETY, ...cite }) };
const CODE = { kind: 'code', heading: SEVENTY, code: { text: Array(12).fill('W'.repeat(80)).join('\n'), language: 'sh', ...cite } };
const EVERY_KIND = [
  { kind: 'title', heading: SEVENTY, kicker: 'Week 12' },
  POINTS,
  CHART,
  CODE,
  { kind: 'closing', heading: SEVENTY, points: [{ text: NINETY, ...cite }] },
  { kind: 'closing', heading: SEVENTY },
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

test('a slide with far too many elements or lines is refused', () => {
  const [title] = elementsOf({ kind: 'title', heading: 'x' });
  assert.match(problemsOf(Array(31).fill(title))[0]?.problem ?? '', /31 elements; at most 30/);
  const code = elementsOf(CODE)[1]!;
  assert.match(problemsOf(Array(12).fill(code))[0]?.problem ?? '', /more on the slide than can be drawn/);
});

test('colours reach the drawing in the one form the manifest takes', () => {
  const { background_color, texts, rectangles } = drawn(elementsOf(CODE));
  assert.deepEqual([background_color, texts[0]?.color, rectangles[0]?.color], ['#ffffff', '#17202a', '#e8eaec']);
});
