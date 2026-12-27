// What a key does in the teleprompter, and when it is left to the control that has the focus.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actionOfKey } from './page/recording/teleprompter-keys.ts';

const press = (key: string, isRepeat = false) => ({ key, isRepeat, hasModifier: false });

test('Space and the arrows work while the focus is on no control', () => {
  assert.equal(actionOfKey(press(' '), 'none'), 'main');
  assert.equal(actionOfKey(press('ArrowUp'), 'none'), 'faster');
  assert.equal(actionOfKey(press('ArrowDown'), 'none'), 'slower');
  assert.equal(actionOfKey(press('ArrowLeft'), 'none'), 'earlier');
  assert.equal(actionOfKey(press('ArrowRight'), 'none'), 'later');
  assert.equal(actionOfKey(press('Escape'), 'none'), null, 'the dialog itself listens to it');
  assert.equal(actionOfKey(press('a'), 'none'), null);
});

test('a control keeps the keys it uses itself, and only those', () => {
  assert.equal(actionOfKey(press(' '), 'button'), null);
  assert.equal(actionOfKey(press('ArrowUp'), 'button'), 'faster');
  assert.equal(actionOfKey(press('ArrowUp'), 'slider'), null);
  assert.equal(actionOfKey(press('ArrowRight'), 'slider'), null);
  assert.equal(actionOfKey(press(' '), 'slider'), 'main');
  for (const key of [' ', 'ArrowUp', 'ArrowLeft']) {
    assert.equal(actionOfKey(press(key), 'field'), null);
  }
});

test('a key kept down changes the speed again and again, but starts and moves on only once', () => {
  assert.equal(actionOfKey(press('ArrowUp', true), 'none'), 'faster');
  assert.equal(actionOfKey(press(' ', true), 'none'), 'ignore');
  assert.equal(actionOfKey(press('ArrowRight', true), 'button'), 'ignore');
  assert.equal(actionOfKey(press('Enter', true), 'button'), 'ignore');
  assert.equal(actionOfKey(press('Enter'), 'button'), null);
});

test('a key together with Ctrl, Alt or the command key belongs to the browser', () => {
  assert.equal(actionOfKey({ key: 'ArrowLeft', isRepeat: false, hasModifier: true }, 'none'), null);
});
