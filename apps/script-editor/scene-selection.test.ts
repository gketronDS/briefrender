// Which scene is selected: by a press, by playing, and after the plan got other scenes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeSceneSelection } from './page/scene-selection.ts';

function selectionOf(sceneIds: string[]) {
  const selection = makeSceneSelection();
  selection.showPlan(sceneIds);
  selection.leaveGone();
  return selection;
}

test('the first scene is selected first, and a press selects another', () => {
  assert.equal(makeSceneSelection().selectedId(), null);
  const selection = selectionOf(['a', 'b', 'c']);
  assert.equal(selection.selectedId(), 'a');
  selection.press('c');
  assert.equal(selection.selectedId(), 'c', 'also when there is no video');
});

test('the selection follows the video only while the inspector is closed', () => {
  const selection = selectionOf(['a', 'b', 'c']);
  selection.showPlace('b');
  assert.deepEqual([selection.selectedId(), selection.otherShownId()], ['b', null]);
  selection.hold(true);
  selection.showPlace('c');
  assert.deepEqual([selection.selectedId(), selection.otherShownId()], ['b', 'c']);
  selection.press('a');
  assert.equal(selection.selectedId(), 'a');
  selection.hold(false);
  assert.deepEqual([selection.selectedId(), selection.otherShownId()], ['c', null], 'closing catches up with the video');
});

test('a video that goes away leaves the selection where it is', () => {
  const selection = selectionOf(['a', 'b']);
  selection.showPlace('b');
  selection.showPlace(null);
  assert.deepEqual([selection.selectedId(), selection.otherShownId()], ['b', null]);
});

test('a video that is older than the plan never selects a scene that is gone', () => {
  const selection = selectionOf(['a', 'b']);
  selection.showPlace('z');
  assert.equal(selection.selectedId(), 'a');
});

test('a plan in another order keeps the selected scene', () => {
  const selection = selectionOf(['a', 'b', 'c']);
  selection.press('b');
  selection.showPlan(['c', 'b', 'new', 'a']);
  selection.leaveGone();
  assert.equal(selection.selectedId(), 'b');
});

test('from a selected scene that is gone it goes to the next one, or else to the one before', () => {
  const cases: [pressed: string, idsNow: string[], expected: string | null][] = [
    ['b', ['a', 'c'], 'c'],
    ['b', ['c', 'a'], 'c'],
    ['c', ['a', 'b'], 'b'],
    ['b', ['x', 'y'], 'x'],
    ['b', [], null],
  ];
  for (const [pressed, idsNow, expected] of cases) {
    const selection = selectionOf(['a', 'b', 'c']);
    selection.press(pressed);
    selection.showPlan(idsNow);
    selection.leaveGone();
    assert.equal(selection.selectedId(), expected, `${pressed} in ${idsNow}`);
  }
});

test('a gone scene stays selected until it is left, also when the plan changes twice', () => {
  const selection = selectionOf(['a', 'b', 'c', 'd']);
  selection.press('b');
  selection.hold(true);
  selection.showPlan(['a', 'c', 'd']);
  assert.equal(selection.selectedId(), 'b');
  selection.showPlan(['a', 'd']);
  assert.equal(selection.selectedId(), 'b');
  selection.leaveGone();
  assert.equal(selection.selectedId(), 'd');

  selection.showPlan(['a']);
  selection.showPlan(['a', 'd']);
  selection.leaveGone();
  assert.equal(selection.selectedId(), 'd', 'a scene that came back is still the selected one');
});
