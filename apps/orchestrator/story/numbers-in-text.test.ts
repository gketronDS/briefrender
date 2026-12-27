import assert from 'node:assert/strict';
import { test } from 'node:test';
import { numbersNotIn } from './numbers-in-text.ts';

test('a number that the quotes give is accepted in another spelling', () => {
  assert.deepEqual(numbersNotIn('1250 users, 12 percent, 2.5 hours', ['1,250 users', '12% of them', 'took 2.50 hours']), []);
});

test('a number that no quote gives is named', () => {
  assert.deepEqual(numbersNotIn('Saves 40% in 3 weeks', ['Saves 4% in 3 weeks']), ['40%']);
});

test('a count is not a percentage', () => {
  assert.deepEqual(numbersNotIn('5% of users', ['5 users']), ['5%']);
  assert.deepEqual(numbersNotIn('5 users', ['5% of users']), ['5']);
});

test('a version is compared as it is written', () => {
  assert.deepEqual(numbersNotIn('Version 1.2.30', ['version 1.2.3']), ['1.2.30']);
});

test('a text without digits states no number', () => {
  assert.deepEqual(numbersNotIn('Twice as fast', []), []);
});
