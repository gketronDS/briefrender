import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changedWords, placesOf, swapWords } from './swap-words.ts';

test('the changed words are what stands between the shared start and the shared end', () => {
  assert.deepEqual(changedWords('All 318 tests pass', 'All 324 tests pass'), { before: '318', after: '324' });
  assert.deepEqual(changedWords('Review is on Tuesday.', 'Review is on Friday.'), { before: 'Tuesday', after: 'Friday' });
  assert.deepEqual(changedWords('318 of 320 pass', '324 of 326 pass'), { before: '318 of 320', after: '324 of 326' });
  // The shared words must not be counted from both ends at once.
  assert.deepEqual(changedWords('a b a', 'a a'), null);
});

test('words that were only added or only removed give no swap', () => {
  assert.equal(changedWords('All tests pass', 'All 318 tests pass'), null);
  assert.equal(changedWords('All 318 tests pass', 'All tests pass'), null);
  assert.equal(changedWords('All tests pass', 'All tests pass'), null);
  assert.equal(changedWords('All tests pass.', 'All tests pass!'), null);
});

test('only whole words and whole numbers are found', () => {
  assert.deepEqual(placesOf('95', 'It took 95 ms, or 95%.'), [8, 18]);
  for (const text of ['1950', '0.95', '95.5', '1,095', '95,000', 'x95', '95th']) {
    assert.deepEqual(placesOf('95', text), [], text);
  }
  assert.deepEqual(placesOf('a.b (c)', 'a.b (c) and axb (c)'), [0]);
});

test('a swap needs exactly one place', () => {
  const swap = { before: '318', after: '324' };
  assert.equal(swapWords('All 318 tests pass.', [swap]), 'All 324 tests pass.');
  assert.equal(swapWords('All 318 tests pass.', [swap, swap]), 'All 324 tests pass.');
  assert.equal(swapWords('All tests pass.', [swap]), null);
  assert.equal(swapWords('318 ran and 318 passed.', [swap]), null);
});

test('several swaps read the old text, never each other', () => {
  const swaps = [{ before: '95', after: '80' }, { before: '480', after: '95' }];
  assert.equal(swapWords('From 480 ms to 95 ms.', swaps), 'From 95 ms to 80 ms.');
});

test('swaps that contradict or overlap each other give no proposal', () => {
  assert.equal(swapWords('It is 4.', [{ before: '4', after: '5' }, { before: '4', after: '6' }]), null);
  assert.equal(swapWords('It is on Tuesday 9 March.', [{ before: 'Tuesday 9', after: 'Friday 12' }, { before: '9 March', after: '12 March' }]), null);
});

test('a replacement is inserted as it is, dollar signs included', () => {
  assert.equal(swapWords('It costs $5 now.', [{ before: '$5', after: '$& $1' }]), 'It costs $& $1 now.');
});
