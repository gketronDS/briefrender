import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parsePythonFloat, parsePythonInt, pythonStrip } from './python-compat.ts';

test("pythonStrip removes exactly Python's whitespace", () => {
  assert.equal(pythonStrip('\x1c\xa0 a b\u3000\x85'), 'a b');
  assert.equal(pythonStrip('\ufeffx'), '\ufeffx');
});

test('pythonStrip removes every character Python counts as whitespace and nothing else', () => {
  // All 29 characters for which Python 3.13's str.isspace() is true, from
  // [c for c in map(chr, range(0x110000)) if c.isspace()].
  const everyPythonWhitespace = [
    '\u0009', '\u000a', '\u000b', '\u000c', '\u000d',
    '\u001c', '\u001d', '\u001e', '\u001f',
    '\u0020', '\u0085', '\u00a0', '\u1680',
    '\u2000', '\u2001', '\u2002', '\u2003', '\u2004', '\u2005',
    '\u2006', '\u2007', '\u2008', '\u2009', '\u200a',
    '\u2028', '\u2029', '\u202f', '\u205f', '\u3000',
  ].join('');
  assert.equal(everyPythonWhitespace.length, 29);
  assert.equal(pythonStrip(`${everyPythonWhitespace}word${everyPythonWhitespace}`), 'word');

  // Look-alikes Python does not count as whitespace stay: the byte-order mark
  // (U+FEFF), the zero-width space (U+200B) and the Mongolian vowel separator
  // (U+180E, whitespace in older Unicode versions).
  for (const notWhitespace of ['\ufeff', '\u200b', '\u180e']) {
    const wrapped = `${notWhitespace}word${notWhitespace}`;
    assert.equal(pythonStrip(wrapped), wrapped, JSON.stringify(wrapped));
  }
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
  assert.equal(parsePythonFloat('\xa01\u3000'), 1);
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
