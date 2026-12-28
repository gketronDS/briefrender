import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isConfirmed } from './sign-in-provider.ts';

test('an address counts as confirmed only when the service says true', () => {
  assert.deepEqual([true, 'true'].map(isConfirmed), [true, true]);
  for (const other of [false, 'false', 'True', 'yes', 1, '', null, undefined, {}]) {
    assert.equal(isConfirmed(other), false, String(other));
  }
});
