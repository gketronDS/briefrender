import assert from 'node:assert/strict';
import { test } from 'node:test';
import { printable } from './refusals.ts';

test('ordinary text of any language is shown as it is, in quotes', () => {
  assert.equal(printable('Résumé 会議 עברית 😀'), '"Résumé 会議 עברית 😀"');
});

test('a quote, a line break and a control character are written as escapes', () => {
  assert.equal(printable('a"b\nc\u001b[31m\0'), '"a\\"b\\nc\\u001b[31m\\u0000"');
});

test('characters that act on a terminal, reorder text or cannot be seen are written as escapes', () => {
  assert.equal(printable('a\u202eb\u009b2J\u007f'), '"a\\u{202e}b\\u{9b}2J\\u{7f}"');
  // Every control, format and line-separating character there is, and the fillers that look empty.
  const invisible = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115f\u1160\u3164\uffa0]/u;
  for (let codePoint = 0; codePoint <= 0x10ffff; codePoint += 1) {
    const character = String.fromCodePoint(codePoint);
    if (invisible.test(character)) {
      assert.match(printable(character), /^"\\[\x21-\x7e]+"$/, codePoint.toString(16));
    }
  }
});

test('long text is cut, and half a character pair at the cut is written as an escape', () => {
  assert.equal(printable('x'.repeat(201)), `"${'x'.repeat(200)}…"`);
  assert.equal(printable('x'.repeat(199) + '😀'), `"${'x'.repeat(199)}\\ud83d…"`);
});
