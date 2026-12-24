import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readPythonTextCases } from './testing/reference-runs.ts';
import type { PythonTextCase } from './testing/reference-runs.ts';
import {
  fillPromptTemplate,
  formatFixed,
  pythonFloatRepr,
  pythonJsonDumps,
  pythonRepr,
  pythonRoundToInt,
  pythonSplitWhitespace,
  pythonStrip,
  pythonSum,
  pythonVerbatim,
  roundHalfEven,
  sanitizeForPrompt,
  splitSentences,
} from './python-text.ts';

// Runs the TypeScript copy of the Python function a recorded case names.
// The case shapes are in apps/orchestrator/fixtures/reference/README.md ("Case shapes").
function runCase(oneCase: PythonTextCase): unknown {
  const input = oneCase.input;
  switch (oneCase.function) {
    case 'sanitize_for_prompt': {
      const { text, max_len } = input as { text: string; max_len: number };
      return sanitizeForPrompt(text, max_len);
    }
    case 'repr':
      return pythonRepr(input);
    case 'json.dumps':
      return pythonJsonDumps(input);
    case 'round': {
      const { x, ndigits } = input as { x: number; ndigits: number | null };
      return ndigits === null ? pythonRoundToInt(x) : roundHalfEven(x, ndigits);
    }
    case 'format': {
      const { x, spec } = input as { x: number; spec: string };
      const digitsMatch = /^\.(\d+)f$/.exec(spec);
      if (digitsMatch === null) {
        throw new Error(`unexpected format spec ${spec}`);
      }
      return formatFixed(x, Number(digitsMatch[1]));
    }
    case 'str.split':
      return pythonSplitWhitespace(input as string);
    case 'str.strip':
      return pythonStrip(input as string);
    case 'sentence_split':
      return splitSentences(input as string);
    case '_verbatim':
      return pythonVerbatim(input);
    default:
      throw new Error(`no TypeScript copy for the recorded function ${oneCase.function}`);
  }
}

// How many cases the recorded file holds. The count is checked so that an empty or cut-short
// file fails here instead of passing with nothing replayed. Re-recording the cases means
// updating this number.
const RECORDED_CASE_COUNT = 96;

test('every recorded Python case gives the same result', async (t) => {
  const cases = await readPythonTextCases();
  assert.equal(cases.length, RECORDED_CASE_COUNT);
  for (const oneCase of cases) {
    await t.test(`${oneCase.function} ${JSON.stringify(oneCase.input)}`, () => {
      assert.deepStrictEqual(runCase(oneCase), oneCase.output);
    });
  }
});

test('formatFixed rounds exact ties to even', () => {
  assert.equal(formatFixed(0.125, 2), '0.12');
  assert.equal(formatFixed(22.5, 0), '22');
  // Checked against Python: format(1e22, '.1f') and format(-0.001, '.2f').
  assert.equal(formatFixed(1e22, 1), '10000000000000000000000.0');
  assert.equal(formatFixed(-0.001, 2), '-0.00');
});

test('roundHalfEven and pythonRoundToInt round ties to even', () => {
  assert.equal(roundHalfEven(0.03125, 4), 0.0312);
  assert.equal(pythonRoundToInt(2.5), 2);
  assert.equal(pythonRoundToInt(3.5), 4);
});

test('pythonFloatRepr uses Python layout', () => {
  assert.equal(pythonFloatRepr(10), '10.0');
  assert.equal(pythonFloatRepr(1e16), '1e+16');
  assert.equal(pythonFloatRepr(0.00001), '1e-05');
});

test('pythonRepr writes a dict as Python does', () => {
  assert.equal(pythonRepr({ a: null, b: true, c: "it's" }), "{'a': None, 'b': True, 'c': \"it's\"}");
});

test('pythonJsonDumps escapes non-ASCII and writes numbers as floats', () => {
  assert.equal(pythonJsonDumps({ t: 'Revenue (€m)', v: [10, null] }), '{"t": "Revenue (\\u20acm)", "v": [10.0, null]}');
});

test('sanitizeForPrompt counts code points', () => {
  assert.equal(sanitizeForPrompt('a\u0001b\n😀c', 3), 'ab\n');
  assert.equal(sanitizeForPrompt('😀😀', 1), '😀');
});

test('pythonSplitWhitespace splits on \\x1c but not on \\ufeff', () => {
  assert.deepStrictEqual(pythonSplitWhitespace('a\x1cb\ufeffc'), ['a', 'b\ufeffc']);
});

test('fillPromptTemplate fills each field once', () => {
  assert.equal(fillPromptTemplate('{a}{b}', { a: '{b}', b: 'x' }), '{b}x');
});

test('fillPromptTemplate refuses a field it has no value for', () => {
  assert.throws(() => fillPromptTemplate('{missing}', {}), /missing/);
});

test('pythonSum adds floats as Python 3.12 and later do (compensated)', () => {
  // Checked against Python 3.13.18: sum([0.1] * 10) and sum([1e16, 1.0, -1e16]).
  // Adding left to right would give 0.9999999999999999 and 0.0.
  assert.equal(pythonSum(Array.from({ length: 10 }, () => 0.1)), 1.0);
  assert.equal(pythonSum([1e16, 1.0, -1e16]), 1.0);
  assert.equal(pythonSum([]), 0);
});
