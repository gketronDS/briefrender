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

test('a sign, a scale or a unit that the source has is not left out', () => {
  const cases = [
    ['It has 250 users', '1\u00a0250 users'],
    ['Profit was $5 million', '-$5 million'],
    ['Profit grew 5%', 'Profit: -5%'],
    ['Profit grew 5%', 'Profit: \u22125%'],
    ['It rose 5%', 'rose .5%'],
    ['A change of 12', '12 % there'],
    ['It costs $5 billion', '$5 million'],
    ['It costs $5', '$5m'],
    ['The error is 1', '1e6'],
    ['It has 10 parts', '10^6 parts'],
    ['It took 1.25 days', '1.250 days'],
    ['It is 3x faster', '3 users'],
    ['It rose 5%', 'rose 5 percentage points'],
    ['It costs $5', '$5 M'],
    ['It costs $5', '\u20ac5 Mio.'],
    ['It costs $500', '$500 K'],
    ['1,250 customers signed', 'In Q1 250 customers signed up'],
    ['5,200 people came', 'On May 5 200 people came'],
  ] as const;
  for (const [text, quote] of cases) {
    assert.equal(numbersNotIn(text, [quote]).length, 1, `${text} from ${quote}`);
  }
});

test('one value in two spellings is the same number', () => {
  const cases = [
    ['1,250 users', '1\u00a0250 users'],
    ['1,250,000 users', '1 250 000 users'],
    ['$1,250', '$1 250'],
    ['250 customers signed', 'In Q1 250 customers signed up'],
    ['between 10% and 20%', '10%\u201320%'],
    ['between 10% and 20%', '10%-20%'],
    ['up to $10', '$5 \u2013$10'],
    ['$5 million', '$5MM'],
    ['5 million people', '5M people'],
    ['Waste fell by 12%', 'Waste: -12%'],
    ['4 by 100', '4 x 100 m'],
    ['1920 by 1080', '1920x1080'],
    ['$5 million', '$5m'],
    ['1.1 million', '1,100,000'],
    ['0.5%', '.5 %'],
    ['3x faster', '3 times faster'],
    ['10 to 20', '10-20'],
    ['a 4K screen', '4k'],
    ['GPT-5', 'GPT-5 and 2026-12-27'],
    ['In 2025 there were 100', 'In 2025 100 came'],
  ] as const;
  for (const [text, quote] of cases) {
    assert.deepEqual(numbersNotIn(text, [quote]), [], `${text} from ${quote}`);
  }
});
