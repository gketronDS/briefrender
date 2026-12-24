import assert from 'node:assert/strict';
import { test } from 'node:test';
import { escapeInvisible, printable } from './safe-text.ts';

test('printable quotes ordinary text and leaves accents and emoji alone', () => {
  assert.equal(printable('Déjà vu 🎬'), '"Déjà vu 🎬"');
});

test('printable shows control, bidirectional and invisible characters as escapes', () => {
  assert.equal(printable('a\u001b[31m\n"b"'), '"a\\u001b[31m\\n\\"b\\""');
  for (const code of [0x7f, 0x85, 0x9b, 0xad, 0x061c, 0x200b, 0x200e, 0x200f, 0x2028, 0x2029, 0x202a, 0x202e, 0x2060, 0x2066, 0x2069, 0xfeff]) {
    const escaped = `\\u${code.toString(16).padStart(4, '0')}`;
    assert.equal(printable(`a${String.fromCharCode(code)}b`), `"a${escaped}b"`);
  }
});

test('tag characters, which can hide a whole sentence, are shown as escapes', () => {
  assert.equal(printable('a\u{e0000}\u{e0041}\u{e007f}b'), '"a\\udb40\\udc00\\udb40\\udc41\\udb40\\udc7fb"');
  assert.equal(JSON.parse(printable('a\u{e0041}b')), 'a\u{e0041}b');
  assert.equal(printable('\u{e0100}'), '"\u{e0100}"');
});

test('printable cuts long text and says so', () => {
  assert.equal(printable('x'.repeat(1_000_000)), `"${'x'.repeat(100)}"… (cut)`);
});

test('escaping the invisible characters of JSON text does not change what it means', () => {
  const value = { title: 'left \u202e right \u009b \u200d end' };
  const escaped = escapeInvisible(JSON.stringify(value));
  assert.match(escaped, /^[\x20-\x7e]+$/);
  assert.deepEqual(JSON.parse(escaped), value);
});
