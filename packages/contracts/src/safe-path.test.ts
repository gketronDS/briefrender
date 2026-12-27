import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isSafeRelativePath } from './safe-path.ts';

test('a path inside the folder is safe', () => {
  for (const path of ['assets/abc.png', 'deck.json', 'assets/a..b.png']) {
    assert.equal(isSafeRelativePath(path), true, path);
  }
});

test('a path that could lead out of the folder is not safe', () => {
  for (const path of ['', '/etc/x', '../x', 'assets/../plan.json', './x', 'assets//x', 'assets/', 'C:x', 'assets\\x', 'x\0y']) {
    assert.equal(isSafeRelativePath(path), false, JSON.stringify(path));
  }
});
