// Where the teleprompter must stand for each word, given where the browser has put the words.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lineStartAt, offsetAt, positionAt, stopsOfWords } from './page/recording/reading-lines.ts';

// Lines of 100 px. The second word of the first line is in a font with other heights.
const WORDS = [
  { firstLine: { top: 0, bottom: 100 }, lastLine: { top: 0, bottom: 100 } },
  { firstLine: { top: 20, bottom: 110 }, lastLine: { top: 20, bottom: 110 } },
  { firstLine: { top: 100, bottom: 200 }, lastLine: { top: 100, bottom: 200 } },
  { firstLine: { top: 100, bottom: 200 }, lastLine: { top: 100, bottom: 200 } },
  { firstLine: { top: 100, bottom: 200 }, lastLine: { top: 100, bottom: 200 } },
  { firstLine: { top: 100, bottom: 200 }, lastLine: { top: 100, bottom: 200 } },
  { firstLine: { top: 300, bottom: 400 }, lastLine: { top: 300, bottom: 400 } },
];

test('there is one stop for each line, and one behind the last word', () => {
  assert.deepEqual(stopsOfWords(WORDS), [
    { position: 0, offset: 50 },
    { position: 2, offset: 150 },
    { position: 6, offset: 350 },
    { position: 7, offset: 450 },
  ]);
  assert.deepEqual(stopsOfWords([]), []);
});

test('a last word that fills several lines moves past all of them', () => {
  const longWord = { firstLine: { top: 0, bottom: 100 }, lastLine: { top: 400, bottom: 500 } };
  assert.deepEqual(stopsOfWords([longWord]), [{ position: 0, offset: 50 }, { position: 1, offset: 550 }]);
});

test('the offset runs evenly from one line to the next, and back', () => {
  const stops = stopsOfWords(WORDS);
  for (const [position, offset] of [[0, 50], [1, 100], [2, 150], [4, 250], [6, 350], [6.5, 400], [7, 450]] as const) {
    assert.equal(offsetAt(stops, position), offset);
    assert.equal(positionAt(stops, offset), position);
  }
});

test('outside the text the first or the last stop counts', () => {
  const stops = stopsOfWords(WORDS);
  assert.equal(offsetAt(stops, -1), 50);
  assert.equal(offsetAt(stops, 99), 450);
  assert.equal(positionAt(stops, -500), 0);
  assert.equal(positionAt(stops, 9_999), 7);
  assert.equal(offsetAt([], 3), 0);
  assert.equal(positionAt([], 3), 0);
});

test('line by line, a line stays until its last word is over', () => {
  const stops = stopsOfWords(WORDS);
  assert.equal(lineStartAt(stops, 1.9), 0);
  assert.equal(lineStartAt(stops, 2), 2);
  assert.equal(lineStartAt(stops, 5.9), 2);
  assert.equal(lineStartAt(stops, 7), 6, 'the last line does not leave before the end');
});
