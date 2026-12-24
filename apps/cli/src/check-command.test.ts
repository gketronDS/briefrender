import assert from 'node:assert/strict';
import { test } from 'node:test';
import { safeText } from './check-files.ts';

test('safeText cuts long text and escapes what a terminal would act on', () => {
  assert.equal(safeText('é "quoted" ٣'), 'é "quoted" ٣');
  assert.equal(safeText('a\r\n\u001b[2J\u009b\u2028\ud800'), 'a\\u{d}\\u{a}\\u{1b}[2J\\u{9b}\\u{2028}\\u{d800}');
  assert.equal(safeText('x'.repeat(301)), `${'x'.repeat(300)}...`);
});
