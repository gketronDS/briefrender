import assert from 'node:assert/strict';
import { test } from 'node:test';
import { escapeFilterPath } from './escape.ts';

test('escapeFilterPath protects every special character', () => {
  const escaped = escapeFilterPath("/tmp/we ird,dir[1]'s:x;y/font.otf");
  assert.equal(escaped, String.raw`\'/tmp/we ird\,dir\[1\]\'\\\'\'s:x\;y/font.otf\'`);
});

test('a plain path is only quoted', () => {
  assert.equal(escapeFilterPath('/tmp/a/b.txt'), String.raw`\'/tmp/a/b.txt\'`);
});

test('a path with a line break is refused', () => {
  assert.throws(() => escapeFilterPath('/tmp/a\nb'));
  assert.throws(() => escapeFilterPath('/tmp/a\rb'));
  assert.throws(() => escapeFilterPath('/tmp/a\0b'));
});
