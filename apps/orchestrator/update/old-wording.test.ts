import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isTelling, mentions, numbersGone } from './old-wording.ts';

test('a number is found however it is written, and not inside another number', () => {
  for (const text of ['It takes 95ms.', 'Down to 95.', '95-fold', '$95', '(95)']) {
    assert.equal(mentions('95', text), true, text);
  }
  for (const text of ['1950', '0.95', '95.5', 'v95', '195', '95,000']) {
    assert.equal(mentions('95', text), false, text);
  }
  assert.equal(mentions('1318', 'All 1,318 tests pass'), true);
  assert.equal(mentions('1,318', 'All 1318 tests pass'), true);
});

test('words are found whatever their capitals', () => {
  assert.equal(mentions('Four', 'The team merged four pull requests.'), true);
  assert.equal(mentions('four', 'fourteen'), false);
});

test('numbers that a new text no longer says', () => {
  assert.deepEqual(numbersGone('480 ms to 95 ms, 95 at best', '480 ms to 80 ms'), ['95']);
  assert.deepEqual(numbersGone('Q3 has 318 on v22 and 3_000', 'Q3 has 324 on v22 and 3_000'), ['318']);
});

test('small words that stand everywhere tell nothing', () => {
  assert.deepEqual(['is', 'the', 'a', '4', 'two', 'Four', 'is open'].filter(isTelling), ['4', 'two', 'Four', 'is open']);
});
