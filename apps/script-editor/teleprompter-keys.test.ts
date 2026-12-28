// What a key does in the teleprompter, when it is left to the control that has the focus, and which
// scene the arrows go to.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actionOfKey, nearestScene } from './page/recording/teleprompter-keys.ts';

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

const threeScenes = [{ id: 'a', text: 'One.' }, { id: 'b', text: 'Two.' }, { id: 'c', text: 'Three.' }];
const orderOfThree = ['a', 'b', 'c'];

test('the arrows go to the nearest scene with words', () => {
  const secondIsEmpty = [{ id: 'a', text: 'One.' }, { id: 'b', text: ' \n' }, { id: 'c', text: 'Three.' }];
  assert.equal(nearestScene(threeScenes, orderOfThree, 'a', 1)?.id, 'b');
  assert.equal(nearestScene(secondIsEmpty, orderOfThree, 'a', 1)?.id, 'c');
  assert.equal(nearestScene(secondIsEmpty, orderOfThree, 'c', -1)?.id, 'a');
  assert.equal(nearestScene(threeScenes, orderOfThree, 'a', -1), null);
  assert.equal(nearestScene(threeScenes, orderOfThree, 'c', 1), null);
});

test('a scene that has left the plan keeps its place between those that are still there', () => {
  const secondIsGone = [{ id: 'a', text: 'One.' }, { id: 'c', text: 'Three.' }];
  assert.equal(nearestScene(secondIsGone, orderOfThree, 'b', 1)?.id, 'c');
  assert.equal(nearestScene(secondIsGone, orderOfThree, 'b', -1)?.id, 'a');
  assert.equal(nearestScene([{ id: 'a', text: 'One.' }], orderOfThree, 'b', 1), null, 'it does not begin again at the first scene');
  assert.equal(nearestScene([{ id: 'x', text: 'New.' }], orderOfThree, 'b', 1), null);
  assert.equal(nearestScene(threeScenes, [], 'gone', 1), null);
});

test('the order of the plan counts, not an earlier one, while the scene is in the plan', () => {
  const otherOrder = [{ id: 'b', text: 'Two.' }, { id: 'new', text: 'New.' }, { id: 'a', text: 'One.' }];
  assert.equal(nearestScene(otherOrder, orderOfThree, 'b', 1)?.id, 'new');
  assert.equal(nearestScene(otherOrder, orderOfThree, 'a', 1), null);
});
