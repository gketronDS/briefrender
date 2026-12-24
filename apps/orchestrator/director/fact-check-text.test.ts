import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { normalizeForMatching, numbersIn } from './fact-check-text.ts';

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
