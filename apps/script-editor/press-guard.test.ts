// Which presses of the page's paid button count. The times are the browser's, in milliseconds.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makePressGuard } from './page/press-guard.ts';

test('a press counts when it starts and ends while the button is on', () => {
  const guard = makePressGuard();
  guard.turnOn(1_500);
  guard.start(1_600);
  assert.equal(guard.end(1_700), true);
});

test('a press that starts too early never counts, however long it lasts', () => {
  const guard = makePressGuard();
  guard.start(200);
  guard.turnOn(1_500);
  assert.equal(guard.end(9_000), false);
  guard.start(9_100);
  assert.equal(guard.end(9_200), true, 'the next press is a new one');
});

test('a press that ends too early does not count, nor one with a pause in between', () => {
  const guard = makePressGuard();
  assert.equal(guard.end(100), false, 'never turned on');
  guard.turnOn(1_500);
  guard.start(1_600);
  guard.turnOff();
  assert.equal(guard.end(1_700), false);
  guard.turnOn(3_000);
  guard.start(3_100);
  guard.turnOff();
  guard.turnOn(5_000);
  assert.equal(guard.end(5_100), false);
});

test('a click without a press, as a screen reader may send, starts and ends at once', () => {
  const guard = makePressGuard();
  guard.turnOn(1_500);
  assert.equal(guard.end(1_400), false);
  assert.equal(guard.end(1_600), true);
});
