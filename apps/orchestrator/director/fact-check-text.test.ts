import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { comparableText, containsText, isNearVerbatim, narrationStates, normalizeForMatching, numbersClose, numbersIn, searchableNarration } from './fact-check-text.ts';

interface TextCase {
  function: '_numbers_in' | '_norm';
  input: string;
  output: unknown;
}

const textCases = JSON.parse(
  await readFile(new URL('../fixtures/reference/fact-check-text-cases.json', import.meta.url), 'utf8'),
) as TextCase[];

for (const functionName of ['_numbers_in', '_norm'] as const) {
  test(`gives what the reference's ${functionName} gave for every recorded text`, () => {
    const cases = textCases.filter((textCase) => textCase.function === functionName);
    assert.ok(cases.length >= 9);
    for (const { input, output } of cases) {
      const actual = functionName === '_norm' ? normalizeForMatching(input) : numbersIn(input);
      assert.deepStrictEqual(actual, output, JSON.stringify(input));
    }
  });
}

// The pairs the reference's own tests pin.
const ANSWER_PAIRS: [expected: string, narration: string, matches: boolean][] = [
  ['1,200', '1200', true],
  ['1200', '1.2k', true],
  ['$3,500,000', '3.5M', true],
  ['3.5M', 'about 3,500,000 dollars', true],
  ['45%', '45 percent', true],
  ['1,234.56', '1234.56', true],
  ['1,200', '1300', false],
  ['Berlin', '  BERLIN ', true],
  ['Berlin', 'Munich', false],
  ['1,200', '', false],
];

test("matches answers as the reference's own tests do", () => {
  for (const [expected, narration, matches] of ANSWER_PAIRS) {
    assert.equal(narrationStates(expected, searchableNarration(narration)), matches, `${expected} in ${narration}`);
  }
});

test('finds a close number exactly when comparing with every number would', () => {
  const said = [0, 1e-10, 98.9, 99, 101.1, 500, 990, 1009.9, 1010.1, 1010.2, 5e300];
  for (const wanted of [0, 1e-9, 97.95, 99.99, 100, 102.2, 495, 505, 1000, 1020.4, 5.05e300, 6e300]) {
    const expected = said.some((number) => numbersClose(wanted, number));
    const narration = { isBlank: false, normalized: 'zzz', sortedNumbers: Float64Array.from(said) };
    // Written with toFixed, since numbersIn reads no exponent.
    const wantedText = wanted < 1 ? wanted.toFixed(12) : BigInt(Math.floor(wanted)).toString() + (wanted % 1).toFixed(6).slice(1);
    assert.equal(narrationStates(wantedText, narration), expected, wantedText);
  }
});

test('a text with no words is never near-verbatim to anything', () => {
  assert.equal(isNearVerbatim(comparableText('?!'), comparableText('?!')), false);
  assert.equal(isNearVerbatim(comparableText('a b c'), comparableText('')), false);
});

// Each input would take minutes if any step were quadratic.
test('stays fast on hostile texts', () => {
  const started = performance.now();
  const manyNumbers = Array.from({ length: 100_000 }, (_, index) => String(index * 7)).join(' ');
  assert.equal(numbersIn(manyNumbers).length, 100_000);
  assert.equal(narrationStates(`${manyNumbers} 99999999`, searchableNarration(manyNumbers)), true);
  assert.equal(narrationStates(manyNumbers, searchableNarration(`1 ${manyNumbers.slice(0, 1000)}`)), false);

  const megabyte = 1_000_000;
  for (const character of ['7', ',', 'a', ' ', '.', '٣', '\u0301', '\u202e', '$']) {
    const text = `1${character.repeat(megabyte)}!`;
    numbersIn(text);
    comparableText(text);
    searchableNarration(text);
  }
  assert.ok(performance.now() - started < 10_000);
});

test('containsText finds what String.includes finds, for short and long repetitive texts', () => {
  const letters = 'ab ';
  let seed = 1;
  const randomText = (length: number) => Array.from({ length }, () => {
    seed = (seed * 48271) % 2147483647;
    return letters[seed % 3];
  }).join('');
  let found = 0;
  for (let round = 0; round < 3000; round += 1) {
    const text = randomText(200).repeat(1 + (round % 3));
    const start = round % 150;
    const cut = text.slice(start, start + 1 + (round % 60));
    const wanted = round % 2 === 0 ? cut : `${cut.slice(0, -1)}${randomText(1)}`;
    assert.equal(containsText(text, wanted), text.includes(wanted));
    found += Number(text.includes(wanted));
  }
  assert.ok(found > 1500 && found < 3000, String(found));
});
