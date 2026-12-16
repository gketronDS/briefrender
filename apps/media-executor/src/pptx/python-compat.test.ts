import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parsePythonFloat, parsePythonInt, pythonStrip } from './python-compat.ts';

test("pythonStrip removes exactly Python's whitespace", () => {
  assert.equal(pythonStrip('\x1c\xa0 a b　\x85'), 'a b');
  assert.equal(pythonStrip('﻿x'), '﻿x');
});

test('parsePythonFloat accepts what float() accepts and marks the rest', () => {
  assert.equal(parsePythonFloat('10'), 10);
  assert.equal(parsePythonFloat(' 2.5 '), 2.5);
  assert.equal(parsePythonFloat('1e3'), 1000);
  assert.equal(parsePythonFloat('-0.5'), -0.5);
  assert.equal(parsePythonFloat('+.5'), 0.5);
  assert.equal(parsePythonFloat('1_000'), 1000);
  assert.equal(parsePythonFloat('inf'), Infinity);
  assert.equal(parsePythonFloat('-Infinity'), -Infinity);
  assert.ok(Number.isNaN(parsePythonFloat('NaN')));
  // float() trims non-ASCII whitespace but, unlike str.strip(), not \x1c-\x1f
  // (checked against the reference's Python 3.13).
  assert.equal(parsePythonFloat('\xa01　'), 1);
  for (const text of ['', 'abc', '1__0', '_1', '0x10', '\x1c1']) {
    assert.equal(parsePythonFloat(text), 'not_a_float', JSON.stringify(text));
  }
});

// One recorded string from fixtures/charts/python-number-cases.json (see its README).
interface PythonNumberCase {
  text: string;
  float: number | 'inf' | '-inf' | 'nan' | 'raises';
  int: number | 'raises';
}

// The recorded float() result as parsePythonFloat spells it.
function expectedFloat(recorded: PythonNumberCase['float']): number | 'not_a_float' {
  if (recorded === 'raises') {
    return 'not_a_float';
  }
  if (recorded === 'inf') {
    return Infinity;
  }
  if (recorded === '-inf') {
    return -Infinity;
  }
  if (recorded === 'nan') {
    return Number.NaN;
  }
  return recorded;
}

test('parsePythonFloat and parsePythonInt agree with Python on every recorded string', async () => {
  const casesUrl = new URL('../../fixtures/charts/python-number-cases.json', import.meta.url);
  const cases = JSON.parse(await readFile(casesUrl, 'utf8')) as PythonNumberCase[];
  assert.ok(cases.length >= 33, `expected at least 33 recorded strings, found ${cases.length}`);
  for (const numberCase of cases) {
    const label = JSON.stringify(numberCase.text);
    // assert.equal is Object.is here, so NaN equals NaN.
    assert.equal(parsePythonFloat(numberCase.text), expectedFloat(numberCase.float), `float(${label})`);
    const expectedInt = numberCase.int === 'raises' ? 'not_an_int' : numberCase.int;
    assert.equal(parsePythonInt(numberCase.text), expectedInt, `int(${label})`);
  }
});
