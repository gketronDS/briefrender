import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nested } from '../testing/sample-documents.ts';
import { MAX_NESTING, isNestedTooDeeply } from './json-nesting.ts';

test('200 levels are allowed and one more is not', () => {
  assert.equal(isNestedTooDeeply(nested(MAX_NESTING)), false);
  assert.equal(isNestedTooDeeply(nested(MAX_NESTING + 1)), true);
});

test('objects and lists both count, wherever they are', () => {
  assert.equal(isNestedTooDeeply({ flat: [1, 2], deep: [{ list: nested(MAX_NESTING - 3) }] }), false);
  assert.equal(isNestedTooDeeply({ flat: [1, 2], deep: [{ list: nested(MAX_NESTING - 2) }] }), true);
});

test('a hundred thousand levels do not make the check itself fail', () => {
  assert.equal(isNestedTooDeeply(nested(100_000)), true);
});

test('a value that is no container has no levels', () => {
  for (const value of [null, 'text', 3, undefined]) {
    assert.equal(isNestedTooDeeply(value), false);
  }
});
