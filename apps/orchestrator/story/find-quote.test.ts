import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findQuote } from './find-quote.ts';

test('a quote is found across line breaks and returned in the words of the source', () => {
  assert.equal(findQuote("doesn't store your files", 'It doesn\u2019t store\n  your files.'), 'doesn\u2019t store your files');
});

test('changed, added or left-out words are not found', () => {
  const passage = 'The tool does not store files on the server.';
  for (const quote of ['The tool does store files', 'the tool does not store', 'does not store ... on the server', '']) {
    assert.equal(findQuote(quote, passage), null, quote);
  }
});

test('a part of a word or number is not a quote', () => {
  const cases = [
    ['5%', 'It fell by 95% in May.'],
    ['5%', 'It fell by 0.5% in May.'],
    ['5%', 'The change was -5% in May.'],
    ['5%', 'The change was \u22125% in May.'],
    ['a change of 12', 'It was a change of 12.5 points.'],
    ['a change of 12', 'It was a change of 12% there.'],
    ['a change of 12', 'It was a change of 12,000 there.'],
    ['250 users', 'It has 1\u00a0250 users.'],
    ['costs $5', 'It costs $5 million.'],
    ['$5 million', 'Profit was -$5 million.'],
    ['5%', 'It rose .5% in May.'],
    ['a change of 12', 'It was a change of 12 % there.'],
    ['safe to use', 'It is unsafe to use.'],
  ] as const;
  for (const [quote, passage] of cases) {
    assert.equal(findQuote(quote, passage), null, `${quote} in ${passage}`);
  }
});

test('a later whole match counts when an earlier one is only a part', () => {
  assert.equal(findQuote('5%', 'From 95% down to 5%.'), '5%');
  assert.equal(findQuote('a change of 12', 'First, a change of 12.'), 'a change of 12');
});

test('a quote is found with the spaces of its numbers kept, and beside another number', () => {
  assert.equal(findQuote('It has 1 250 users', 'It has\n1\u00a0250 users.'), 'It has 1\u00a0250 users');
  assert.equal(findQuote('250 customers signed', 'In Q1 250 customers signed up.'), '250 customers signed');
  assert.equal(findQuote('20%', 'between 10%\u201320%'), '20%');
});

test('a language without spaces can be quoted from the middle of a sentence', () => {
  assert.equal(findQuote('\u6536\u5165\u589e\u957f\u4e8612%', '2024\u5e74\u6536\u5165\u589e\u957f\u4e8612%'), '\u6536\u5165\u589e\u957f\u4e8612%');
});
