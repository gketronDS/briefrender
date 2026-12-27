import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clockTime, lengthLine, savedLine } from './project-words.ts';

test('a length is written as minutes and seconds', () => {
  assert.deepEqual([0, 9.4, 46.4, 59.6, 120, 3_600].map(clockTime), ['0:00', '0:09', '0:46', '1:00', '2:00', '60:00']);
});

test('only what is known is said', () => {
  assert.equal(lengthLine(7, 46), '0:46 · 7 scenes');
  assert.equal(lengthLine(1, 5), '0:05 · 1 scene');
  assert.equal(lengthLine(2, null), '2 scenes');
  assert.equal(lengthLine(null, null), null);
  assert.equal(savedLine(null), 'Saved on this computer');
  assert.equal(savedLine('2026-01-03T14:05:00.000Z', 'UTC'), 'Saved on this computer · Last changed 3 Jan 2026, 14:05');
});
