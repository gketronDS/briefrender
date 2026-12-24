import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseBrief } from '../../../../packages/contracts/src/brief.ts';
import type { Brief } from '../../../../packages/contracts/src/brief.ts';
import { sampleRenderManifest } from '../../../../packages/contracts/src/testing/sample-render-manifest.ts';
import { CAPTION_STYLE } from '../../../../packages/render/src/captions.ts';
import { captionLayout } from '../../../../packages/render/src/frame-at.ts';
import { DEFAULT_BRAND } from './brand.ts';
import { layOutBrief, SLIDE_HEIGHT_PT, SLIDE_WIDTH_PT } from './layout.ts';
import type { SlideShape, TextShape } from './layout.ts';

function briefWith(slides: unknown[], subtitle?: string): Brief {
  const fact = { id: 'f1', statement: 's', source: { kind: 'statement', by: 'x' } };
  const parsed = parseBrief({ schema_version: 1, title: 'T', subtitle, facts: [fact], slides });
  assert.ok(parsed.status === 'valid', JSON.stringify(parsed));
  return parsed.brief;
}

function slidesOf(brief: Brief): SlideShape[][] {
  const laidOut = layOutBrief(brief, DEFAULT_BRAND);
  assert.ok(laidOut.status === 'laid_out', JSON.stringify(laidOut));
  return laidOut.slides;
}

function textsOf(shapes: SlideShape[] = []): TextShape[] {
  return shapes.filter((shape) => shape.kind === 'text');
}

const cite = { fact_ids: ['f1'] };
const NINETY = 'Reviewers now see the failing check first, so most changes were merged on the day opened..';
const SEVENTY = 'What the platform team delivered this week and what comes after it all';
const EVERY_KIND = [
  { kind: 'title', heading: SEVENTY, kicker: 'Week 12' },
  { kind: 'points', heading: SEVENTY, kicker: 'Done', points: Array(3).fill({ text: NINETY, ...cite }) },
  { kind: 'chart', heading: SEVENTY, chart: { categories: ['a', 'b', 'c'], values: [10, 5, 0], unit: 'days', ...cite } },
  { kind: 'code', heading: SEVENTY, code: { text: Array(12).fill('W'.repeat(80)).join('\n'), language: 'sh', ...cite } },
  { kind: 'closing', heading: SEVENTY, points: [{ text: NINETY, ...cite }] },
  { kind: 'closing', heading: SEVENTY },
];

test('each text of the brief becomes one shape, in reading order, with its facts', () => {
  const [title, points, chart, code] = slidesOf(briefWith(EVERY_KIND, 'Subtitle'));
  const summary = (shapes?: SlideShape[]) => textsOf(shapes).map((shape) => [shape.role, shape.text, shape.factIds]);
  assert.deepEqual(summary(title), [['kicker', 'Week 12', []], ['heading', SEVENTY, []], ['subtitle', 'Subtitle', []]]);
  assert.deepEqual(summary(points).slice(2), Array(3).fill(['point', NINETY, ['f1']]));
  assert.deepEqual(
    summary(chart).slice(1).map(([role, text]) => [role, text]),
    [['chart_unit', 'days'], ['chart_value', '10'], ['chart_category', 'a'], ['chart_value', '5'], ['chart_category', 'b'], ['chart_value', '0'], ['chart_category', 'c']],
  );
  assert.deepEqual(summary(code).map(([role]) => role), ['heading', 'code_language', 'code']);
});

// The highest point a caption can reach, in points on the slide: the top of the band behind a
// cue with as many lines as the video's caption style allows, from the renderer's own layout.
function highestCaptionTop(): number {
  const manifest = sampleRenderManifest();
  manifest.captions.style = CAPTION_STYLE;
  const [cue] = manifest.captions.cues;
  const [line] = cue?.lines ?? [];
  assert.ok(cue !== undefined && line !== undefined);
  const fullestCue = { ...cue, lines: Array(CAPTION_STYLE.max_lines).fill(line) };
  return captionLayout(manifest, fullestCue).band.y * SLIDE_HEIGHT_PT;
}

test('every shape is inside the slide and above the tallest caption, and no two texts overlap', () => {
  const captionTop = highestCaptionTop();
  assert.equal(SEVENTY.length, 70);
  assert.equal(NINETY.length, 90);
  for (const shapes of slidesOf(briefWith(EVERY_KIND, 'Subtitle '.repeat(13)))) {
    for (const { box, name } of shapes) {
      assert.ok(box.x >= 0 && box.x + box.width <= SLIDE_WIDTH_PT, name);
      assert.ok(box.y >= 0 && box.y + box.height <= captionTop, `${name} ends at ${box.y + box.height}, a caption starts at ${captionTop}`);
    }
    const texts = textsOf(shapes);
    for (const [index, first] of texts.entries()) {
      for (const second of texts.slice(index + 1)) {
        const apartAcross = first.box.x + first.box.width <= second.box.x || second.box.x + second.box.width <= first.box.x;
        const apartDown = first.box.y + first.box.height <= second.box.y || second.box.y + second.box.height <= first.box.y;
        assert.ok(apartAcross || apartDown, `${first.name} and ${second.name}`);
      }
    }
  }
});

test('bar heights are in proportion to the values, on one baseline, and a zero is still a visible line', () => {
  const [chart] = slidesOf(briefWith([EVERY_KIND[2]]));
  const bars = (chart ?? []).filter((shape) => shape.kind === 'rectangle');
  assert.equal(bars.length, 3);
  const [ten, five, zero] = bars.map((bar) => bar.box);
  assert.ok(ten && five && zero);
  assert.equal(ten.height, five.height * 2);
  assert.equal(zero.height, 1);
  assert.equal(ten.y + ten.height, five.y + five.height);
  assert.equal(ten.y + ten.height, zero.y + zero.height);
});

test('a chart of zeros has no division by zero', () => {
  const [chart] = slidesOf(briefWith([{ kind: 'chart', heading: 'x', chart: { categories: ['a', 'b'], values: [0, 0], ...cite } }]));
  assert.ok((chart ?? []).every((shape) => Number.isFinite(shape.box.y) && shape.box.height > 0));
});

function issuesOf(slides: unknown[]) {
  const laidOut = layOutBrief(briefWith(slides), DEFAULT_BRAND);
  assert.ok(laidOut.status === 'refused');
  return laidOut.issues;
}

test('text that does not fit its box is refused with its place, never shrunk', () => {
  const issues = issuesOf([
    { kind: 'title', heading: 'ok' },
    { kind: 'points', heading: 'x', points: [{ text: 'W'.repeat(90), ...cite }, { text: 'WWWWW WWW '.repeat(9).trim(), ...cite }] },
    { kind: 'chart', heading: 'x', chart: { categories: ['a', 'b', 'c', 'd', 'e', 'f'], values: [1e15, 1, 2, 3, 4, 0.1 + 0.2], ...cite } },
  ]);
  assert.deepEqual(issues.map((issue) => issue.code), Array(4).fill('text_does_not_fit'));
  assert.equal(issues[0]?.message, 'Slide 2, point 1 holds a word that is wider than its box; shorten or split it.');
  assert.match(issues[1]?.message ?? '', /^Slide 2, point 2 needs 3 lines but only 2 fit; shorten it\.$/);
  assert.match(issues[2]?.message ?? '', /^Slide 3, value 1 /);
});

test('characters the font cannot draw are refused by name', () => {
  const [issue] = issuesOf([{ kind: 'title', heading: 'Ship it 🚀' }]);
  assert.equal(issue?.code, 'characters_not_drawable');
  assert.match(issue?.message ?? '', /^Slide 1, heading uses characters that Liberation Sans cannot draw: U\+1F680 🚀/);

  const [invisible] = issuesOf([{ kind: 'title', heading: 'a\u200f\u200bb' }]);
  assert.equal(invisible?.message, 'Slide 1, heading uses characters that Liberation Sans cannot draw: U+200F, U+200B; remove or replace them.');
  const [many] = issuesOf([{ kind: 'title', heading: '一二三四五六七八九十百千' }]);
  assert.match(many?.message ?? '', /U\+5341 十 and 2 more; remove/);
});
