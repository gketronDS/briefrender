import assert from 'node:assert/strict';
import { test } from 'node:test';
import { containsPhrase } from './phrase-matching.ts';

const cases: [name: string, text: string, phrase: string, expected: boolean][] = [
  ['the same words', 'The export is ready.', 'export is ready', true],
  ['other words', 'The export is late.', 'export is ready', false],
  ['another letter case', 'THE EXPORT Is Ready', 'the export is ready', true],
  ['other white space, line breaks and no-break spaces included', 'The\u00a0export\n  is ready', 'the export is ready', true],
  ['a curly apostrophe in the text', 'It isn\u2019t ready', "isn't ready", true],
  ['a curly apostrophe in the phrase', "It isn't ready", 'isn\u2019t ready', true],
  ['an accent written as a letter and a mark', 'La migracio\u0301n sigue', 'migraci\u00f3n', true],
  ['a letter without its accent is another letter', 'La migracion sigue', 'migraci\u00f3n', false],
  ['the start of a longer word', 'The exporter works', 'export', false],
  ['the end of a longer word', 'It was unfinished', 'finished', false],
  ['the start of a longer number', 'It took 120 ms', '12', false],
  ['a decimal of a longer number', 'It took 3.5 seconds', '5 seconds', false],
  ['the whole part of a decimal number', 'It took 3.5 seconds', 'took 3', false],
  ['a group of a longer number', 'It handled 1,200 orders', '200 orders', false],
  ['a number that ends a sentence', 'It took 12. Then it stopped.', 'took 12', true],
  ['a later place, after a place inside a word', 'Unfinished on Monday, finished on Friday', 'finished', true],
  ['a phrase that ends in a sign', 'Errors fell by 12% overall', 'by 12%', true],
];

for (const [name, text, phrase, expected] of cases) {
  test(`${name}: ${expected ? 'found' : 'not found'}`, () => {
    assert.equal(containsPhrase(text, phrase), expected);
  });
}

test('an empty phrase is found nowhere', () => {
  assert.equal(containsPhrase('Some text', ' '), false);
});
