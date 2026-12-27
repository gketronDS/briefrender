import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSpeechGuard } from './spending-guard.ts';

test('requests and characters are both held to the approval', () => {
  const byRequests = createSpeechGuard({ maxRequests: 1, maxCharacters: 100 });
  assert.equal(byRequests.reserve(10), null);
  assert.match(byRequests.reserve(10) ?? '', /covers 1 requests and 100 characters/);
  const byCharacters = createSpeechGuard({ maxRequests: 9, maxCharacters: 100 });
  assert.equal(byCharacters.reserve(60), null);
  assert.notEqual(byCharacters.reserve(41), null);
  assert.equal(byCharacters.reserve(40), null);
  // A refused request is not counted.
  assert.deepStrictEqual(byCharacters.readCount(), { requestsSent: 2, charactersSent: 100 });
});

test('a stopped guard refuses everything, with the first reason', () => {
  const guard = createSpeechGuard({ maxRequests: 9, maxCharacters: 100 });
  assert.equal(guard.isStopped(), false);
  guard.stop('first');
  guard.stop('second');
  assert.deepStrictEqual([guard.isStopped(), guard.reserve(1)], [true, 'first']);
});

test('numbers that are not counts never pass', () => {
  assert.throws(() => createSpeechGuard({ maxRequests: Number.NaN, maxCharacters: 1 }));
  assert.throws(() => createSpeechGuard({ maxRequests: 1, maxCharacters: Infinity }));
  const guard = createSpeechGuard({ maxRequests: 9, maxCharacters: 100 });
  for (const characters of [Number.NaN, -1, 0.5]) {
    assert.notEqual(guard.reserve(characters), null);
  }
});
