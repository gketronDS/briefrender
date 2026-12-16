import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePythonFloat, pythonStrip } from './python-compat.ts';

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
