import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sampleRenderManifest } from '../../contracts/src/testing/sample-render-manifest.ts';
import { readReferenceRun } from '../../../apps/orchestrator/director/testing/reference-runs.ts';
import { CAPTION_STYLE, cutSceneCues, normalizeCaptionText } from './captions.ts';
import type { SceneCue, SceneCuesResult } from './captions.ts';
import { loadCaptionFontMetrics } from './font-metrics.ts';

const metrics = await loadCaptionFontMetrics();

function cut(narration: string, frameCount: number, drawn = true): SceneCuesResult {
  return cutSceneCues(narration, frameCount, CAPTION_STYLE, metrics, { drawn });
}

function cuesOf(result: SceneCuesResult): SceneCue[] {
  assert.ok(result.ok, `expected cues, got ${JSON.stringify(result)}`);
  return result.cues;
}

function lineTexts(cues: SceneCue[]): string[][] {
  return cues.map((cue) => cue.lines.map((line) => line.text));
}

function frames(cues: SceneCue[]): number[][] {
  return cues.map((cue) => [cue.startFrame, cue.endFrame]);
}

test('CAPTION_STYLE is the sample manifest style', () => {
  assert.deepStrictEqual(CAPTION_STYLE, sampleRenderManifest().captions.style);
});

test('cuts the charts scene 1 narration into the pinned cues', async () => {
  const run = await readReferenceRun('charts', 'standard');
  const plan = run.video_plan as { scenes: { narration: { text: string } }[] };
  const narration = plan.scenes[0]?.narration.text ?? '';
  const cues = cuesOf(cut(narration, 415));
  assert.deepStrictEqual(frames(cues), [[0, 150], [150, 300], [300, 415]]);
  assert.deepStrictEqual(lineTexts(cues), [
    ['Revenue climbs steadily across the four', 'quarters while cost stays below it in'],
    ['every period and the gap. Revenue climbs', 'steadily across the four quarters while'],
    ['cost stays below it in every period and', 'the gap.'],
  ]);
  assert.equal(cues[0]?.lines[0]?.width_em, 19.30517578125);
});

test('wide letters break a line before 42 characters', () => {
  const cues = cuesOf(cut('WWWWWWWWWW WWWWWWWWWW WWWWWWWWWW WWWW', 30));
  assert.deepStrictEqual(lineTexts(cues), [['WWWWWWWWWW WWWWWWWWWW WWWWWWWWWW', 'WWWW']]);
});

test('a line that ends a sentence ends its cue', () => {
  const cues = cuesOf(cut('aaaa bbbb cccc dddd eeee ffff gggg hhhh. next words here.', 60));
  assert.deepStrictEqual(lineTexts(cues), [['aaaa bbbb cccc dddd eeee ffff gggg hhhh.'], ['next words here.']]);
});

test('cues share frames by word count and fill the scene', () => {
  const words = Array.from({ length: 30 }, (_, index) => `w${String(index + 1).padStart(2, '0')}`);
  const cues = cuesOf(cut(words.join(' '), 100));
  assert.deepStrictEqual(frames(cues), [[0, 67], [67, 100]]);
  assert.equal(cues[0]?.lines.length, 2);
});

// Cue 1 holds 2 of the 4 words (each long word fills a line), so on 5 frames it ends at
// 5 * 2 / 4 = 2.5 frames. Python rounds a half to the even neighbour (2); Math.round gives 3.
test('a cue end that lands exactly on a half frame is rounded to even', () => {
  const narration = `${'x'.repeat(42)} ${'y'.repeat(42)} a b`;
  const cues = cuesOf(cut(narration, 5));
  assert.deepStrictEqual(lineTexts(cues), [['x'.repeat(42), 'y'.repeat(42)], ['a b']]);
  assert.deepStrictEqual(frames(cues), [[0, 2], [2, 5]]);
});

test('a blank narration has no cues', () => {
  assert.deepStrictEqual(cuesOf(cut('  \n\t ', 30)), []);
});

test('a tab or line break is one space', () => {
  assert.equal(normalizeCaptionText('a\tb\n\nc  '), 'a b c');
});

test('a word longer than 42 characters is split at the line limit and continues', () => {
  const cues = cuesOf(cut('ok ' + 'x'.repeat(43), 30));
  assert.deepStrictEqual(lineTexts(cues), [['ok', 'x'.repeat(42)], ['x']]);
  // Three pieces count as three words: 20 frames for the first two, 10 for the last.
  assert.deepStrictEqual(frames(cues), [[0, 20], [20, 30]]);
});

test('a word wider than the line is split at 35 em with no hyphen', () => {
  const cues = cuesOf(cut('W'.repeat(36) + ' end', 30));
  const lines = lineTexts(cues).flat();
  assert.deepStrictEqual(lines, ['W'.repeat(34), 'WW end']);
  for (const line of cues.flatMap((cue) => cue.lines)) {
    assert.ok(line.width_em <= 35);
  }
});

test('uncovered characters are reported before anything else', () => {
  const result = cut('Up 😀', 30);
  assert.deepStrictEqual(result, { ok: false, problem: { code: 'uncovered_characters', characters: ['😀'] } });
});

test('captions that are not drawn need no font coverage', () => {
  const cues = cuesOf(cut('Up 😀 中', 30, false));
  assert.deepStrictEqual(lineTexts(cues), [['Up 😀 中']]);
});

test('too many cues for the frames is narration_too_dense', () => {
  const result = cut('word '.repeat(100), 1);
  assert.deepStrictEqual(result, { ok: false, problem: { code: 'narration_too_dense', cueCount: 7, frameCount: 1 } });
});
