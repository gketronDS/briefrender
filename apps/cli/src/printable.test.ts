import assert from 'node:assert/strict';
import { test } from 'node:test';
import { printable } from './printable.ts';

test('printable leaves ordinary text, non-ASCII letters included, as it is', () => {
  assert.equal(printable('slide 2 shape 1: placeholder type "bogus" — café'), 'slide 2 shape 1: placeholder type "bogus" — café');
});

test('printable shows an escape sequence as text, so it cannot colour the terminal', () => {
  assert.equal(printable('type "x\u001b[31mRED"'), 'type "x\\u{1b}[31mRED"');
});

test('printable shows a newline as text, so it cannot start a forged line', () => {
  assert.equal(printable('x\nSkipped 0 shapes'), 'x\\u{a}Skipped 0 shapes');
  assert.equal(printable('a\r\tb'), 'a\\u{d}\\u{9}b');
});

test('printable also covers DEL, the C1 controls, line separators and bidirectional overrides', () => {
  assert.equal(printable('a\u007fb\u009bc'), 'a\\u{7f}b\\u{9b}c');
  assert.equal(printable('a\u2028b\u202ec\u2066d'), 'a\\u{2028}b\\u{202e}c\\u{2066}d');
});
