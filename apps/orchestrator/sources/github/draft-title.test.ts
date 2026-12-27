import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitsAsPoint } from '../../../../packages/render/src/slide/layout.ts';
import { UNSAFE_TEXT } from '../../../../packages/contracts/src/testing/unsafe-characters.ts';
import { plainTitle, titlePoint } from './draft-title.ts';

const NOT_SHOWN = 'A change whose title cannot be shown here';

const titles: [title: string, plain: string][] = [
  ['Run the tests on every change', 'Run the tests on every change'],
  ['feat(cli): add a command.', 'Add a command'],
  ['chore: iron out the settings', 'Iron out the settings'],
  // Without 'fix' these would announce the bug.
  ['fix: customers are charged twice', 'Fix: customers are charged twice'],
  ['fix(auth)!: passwords stored in plain text', 'Fix: passwords stored in plain text'],
  ['perf(db): slow order lookup', 'Perf: slow order lookup'],
  ['test(cli): a run that fails', 'Test: a run that fails'],
  ['chore: revert: add guest checkout', 'Revert: add guest checkout'],
  ['ci: build: fix: customers are charged twice', 'Fix: customers are charged twice'],
  ['iOS: open links in the app', 'iOS: open links in the app'],
  ['npm 11 is supported', 'npm 11 is supported'],
  ['Wait for it...', 'Wait for it...'],
  ['  use `withRetry`\n twice ', 'use withRetry twice'],
  // Without its first word this would say the opposite.
  ['revert: add a command', 'Revert: add a command'],
  ['Checkout: retry the call', 'Checkout: retry the call'],
  ['🎉 Ship partial refunds', 'Ship partial refunds'],
  // What is left of these could say something else, or nothing.
  ['feat: ✨ add refunds 👩🏽‍💻', 'Add refunds'],
  ['🇫🇷 French texts 1️⃣', 'French texts 1'],
  ['Rename to Acme™', 'Rename to Acme™'],
  ['Retry \u200b the call', 'Retry the call'],
  ['Use ✅ not ❌ for paid orders', NOT_SHOWN],
  ['日本語 API', NOT_SHOWN],
  ['Use ✓ not ✗ for paid orders', NOT_SHOWN],
  ['It costs ₿5', NOT_SHOWN],
  ['🎉🎉', NOT_SHOWN],
  ['fix: ', NOT_SHOWN],
  [UNSAFE_TEXT, NOT_SHOWN],
];

for (const [title, plain] of titles) {
  test(`the title ${JSON.stringify(title)} becomes ${JSON.stringify(plain)}`, () => assert.equal(plainTitle(title), plain));
}

test('a title that fits is whole, and one that does not is cut at a word', () => {
  assert.equal(titlePoint('Run the tests', 12), 'Run the tests (#12)');
  const long = titlePoint('Export the planned video in one run and '.repeat(5), 12);
  assert.match(long, /^Export the planned video [\w ]+\w… \(#12\)$/);
  assert.ok(long.length > 60, long);
});

test('every title fits as a point: wide letters, one endless word, the longest number', () => {
  for (const title of ['W'.repeat(1_000), 'WWWW '.repeat(200), `a${'-'.repeat(999)}`, 'x', '日'.repeat(1_000)]) {
    const point = titlePoint(title, 999_999_999);
    assert.ok(point.length <= 90 && fitsAsPoint(point), point);
    assert.ok(point.endsWith(' (#999999999)'), point);
  }
});
