import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkWordTimes, wordsFromCharacters } from './word-timing.ts';
import type { CharacterTiming, TimedWord } from './word-timing.ts';

// 100 ms for each character.
function evenly(text: string): CharacterTiming {
  const characters = [...text];
  return { characters, startSeconds: characters.map((_, index) => index / 10), endSeconds: characters.map((_, index) => (index + 1) / 10) };
}

function problemOf(result: { words: unknown } | { problem: string }): string {
  assert.ok('problem' in result, JSON.stringify(result));
  return result.problem;
}

test('a word lasts from its first character to its last', () => {
  assert.deepStrictEqual(wordsFromCharacters('Costs fell, 5%.', evenly('Costs fell, 5%.')), {
    words: [
      { text: 'Costs', start_ms: 0, end_ms: 500 },
      { text: 'fell,', start_ms: 600, end_ms: 1100 },
      { text: '5%.', start_ms: 1200, end_ms: 1500 },
    ],
  });
});

test('one entry may hold several characters, or half of one', () => {
  const joined = { characters: ['Ab', ' ', 'c😀'], startSeconds: [0, 1, 2], endSeconds: [1, 2, 3] };
  assert.deepStrictEqual(wordsFromCharacters('Ab c😀', joined), {
    words: [{ text: 'Ab', start_ms: 0, end_ms: 1000 }, { text: 'c😀', start_ms: 2000, end_ms: 3000 }],
  });
  const halves = { characters: '😀 b'.split(''), startSeconds: [0, 1, 2, 3], endSeconds: [1, 2, 3, 4] };
  assert.deepStrictEqual(wordsFromCharacters('😀 b', halves), {
    words: [{ text: '😀', start_ms: 0, end_ms: 2000 }, { text: 'b', start_ms: 3000, end_ms: 4000 }],
  });
});

test('character times that do not fit the text or each other are refused with a reason', () => {
  const good = evenly('one two');
  assert.match(problemOf(wordsFromCharacters('one too', good)), /not the text that was sent/);
  assert.match(problemOf(wordsFromCharacters('one two', { ...good, endSeconds: good.endSeconds.slice(1) })), /do not have the same length/);
  for (const bad of [Number.NaN, Infinity, -1, 0.05]) {
    const startSeconds = good.startSeconds.with(3, bad);
    assert.match(problemOf(wordsFromCharacters('one two', { ...good, startSeconds })), /not in order/, String(bad));
  }
  const endsBeforeItStarts = { ...good, endSeconds: good.endSeconds.with(2, 0.1) };
  assert.match(problemOf(wordsFromCharacters('one two', endsBeforeItStarts)), /not in order/);
});

test('saved word times are checked against the narration and the length of the clip', () => {
  const words: TimedWord[] = [{ text: 'one', start_ms: 0, end_ms: 400 }, { text: 'two', start_ms: 500, end_ms: 1050 }];
  // A little past the end is a rounding of the service, and is cut to the clip.
  assert.deepStrictEqual(checkWordTimes('one  two', words, 1000), { words: [{ startMs: 0, endMs: 400 }, { startMs: 500, endMs: 1000 }] });
  assert.match(problemOf(checkWordTimes('one too', words, 1000)), /another text/);
  assert.match(problemOf(checkWordTimes('one', words, 1000)), /another text/);
  assert.match(problemOf(checkWordTimes('one two', words, 800)), /after the end of the audio/);
  assert.match(problemOf(checkWordTimes('one two', [...words].reverse(), 2000)), /another text/);
  const mixedUp: TimedWord[] = [{ text: 'one', start_ms: 600, end_ms: 700 }, { text: 'two', start_ms: 500, end_ms: 900 }];
  assert.match(problemOf(checkWordTimes('one two', mixedUp, 1000)), /not in order/);
});
