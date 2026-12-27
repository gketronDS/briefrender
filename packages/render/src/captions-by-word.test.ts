// Cues timed from the words actually spoken.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CAPTION_STYLE, cutSceneCues } from './captions.ts';
import type { SceneCue } from './captions.ts';
import { loadCaptionFontMetrics } from './font-metrics.ts';
import type { SpokenWord } from './scene-timing.ts';

const metrics = await loadCaptionFontMetrics();

function cut(narration: string, frameCount: number, words: SpokenWord[]) {
  const result = cutSceneCues(narration, frameCount, CAPTION_STYLE, metrics, { drawn: true, words });
  assert.ok(result.ok, JSON.stringify(result));
  return result;
}

const frames = (cues: SceneCue[]): number[][] => cues.map((cue) => [cue.startFrame, cue.endFrame]);

// 'One two. Three four.' is cut into one cue per sentence.
const NARRATION = 'One two and some more words to fill it. Three four.';
const wordCount = NARRATION.split(' ').length;

// Words of 100 ms, one after another; the second sentence starts at `secondStartMs`.
function spoken(secondStartMs: number, firstStartMs = 0): SpokenWord[] {
  return Array.from({ length: wordCount }, (_, index) => {
    const startMs = index < wordCount - 2 ? firstStartMs + index * 100 : secondStartMs + (index - (wordCount - 2)) * 100;
    return { startMs, endMs: startMs + 100 };
  });
}

test('a cue starts with its first word, not at its share of the scene', () => {
  // The first sentence is spoken until 0.9 s, the second starts at 1.5 s: frame 45.
  const result = cut(NARRATION, 60, spoken(1500));
  assert.deepStrictEqual(frames(result.cues), [[0, 45], [45, 60]]);
  assert.equal(result.wordTimingProblem, undefined);
  // The word-count share would be frame 49.
  const shared = cutSceneCues(NARRATION, 60, CAPTION_STYLE, metrics);
  assert.ok(shared.ok);
  assert.deepStrictEqual(frames(shared.cues), [[0, 49], [49, 60]]);
});

test('a cue stays through a short pause and goes one second into a long one', () => {
  assert.deepStrictEqual(frames(cut(NARRATION, 200, spoken(1900)).cues)[0], [0, 57]);
  // Spoken until 0.9 s (frame 27), then shown for 30 frames more; the last ends the same way.
  assert.deepStrictEqual(frames(cut(NARRATION, 200, spoken(5000)).cues), [[0, 57], [150, 186]]);
});

test('a cue waits for speech that starts late, but not for a short breath', () => {
  assert.equal(cut(NARRATION, 200, spoken(4000, 500)).cues[0]?.startFrame, 0);
  assert.equal(cut(NARRATION, 200, spoken(4000, 2000)).cues[0]?.startFrame, 60);
});

test('a long word that fills several cues shares out its own time', () => {
  const word = 'x'.repeat(42 * 4);
  const result = cut(word, 66, [{ startMs: 0, endMs: 2000 }]);
  assert.deepStrictEqual(frames(result.cues), [[0, 30], [30, 66]]);
});

test('word times that cannot be used fall back to the word-count share, with the reason', () => {
  const shared = cutSceneCues(NARRATION, 60, CAPTION_STYLE, metrics);
  assert.ok(shared.ok);
  const cases: [SpokenWord[], RegExp][] = [
    [spoken(1500).slice(1), /10 words but 11 were expected/],
    [spoken(1500).map(() => ({ startMs: 0, endMs: 0 })), /same frame/],
    [spoken(9000), /after the end of the scene/],
    [spoken(1500).map((word) => ({ ...word, startMs: Number.NaN })), /not in order/],
    [spoken(1500).reverse(), /not in order/],
  ];
  for (const [words, reason] of cases) {
    const result = cut(NARRATION, 60, words);
    assert.match(result.wordTimingProblem ?? '', reason);
    assert.deepStrictEqual(result.cues, shared.cues);
  }
});

test('for any times in order, the cues are in order, inside the scene and never empty', () => {
  const text = 'Alpha beta gamma. Delta. Epsilon zeta! Eta theta iota kappa? Lambda.';
  let seed = 7;
  const random = (limit: number): number => {
    seed = (seed * 16_807) % 2_147_483_647;
    return seed % limit;
  };
  let usedCount = 0;
  for (let round = 0; round < 500; round += 1) {
    let time = 0;
    const words = text.split(' ').map(() => {
      const startMs = time + random(300);
      time = startMs + random(300);
      return { startMs, endMs: time };
    });
    const frameCount = Math.ceil((time * 30) / 1000) + 6;
    const result = cut(text, frameCount, words);
    usedCount += result.wordTimingProblem === undefined ? 1 : 0;
    let previousEnd = 0;
    for (const cue of result.cues) {
      assert.ok(cue.startFrame >= previousEnd && cue.endFrame > cue.startFrame && cue.endFrame <= frameCount, JSON.stringify(result));
      previousEnd = cue.endFrame;
    }
  }
  assert.ok(usedCount > 250, String(usedCount));
});
