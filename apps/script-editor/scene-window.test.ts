// Which scenes the player keeps loaded, and that a late answer is never used.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeSceneWindow } from './page/player/scene-window.ts';

// Loads that end when the test says so.
function openWindow() {
  const loads: { sceneIndex: number; earlier: string | null; signal: AbortSignal; finish: (media: string) => void; fail: (error: unknown) => void }[] = [];
  let settledCount = 0;
  const scenes = makeSceneWindow<string>(
    (sceneIndex, signal, earlier) => new Promise((finish, fail) => loads.push({ sceneIndex, earlier, signal, finish, fail })),
    () => (settledCount += 1),
  );
  return { scenes, loads, settledCount: () => settledCount };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('only the scenes asked for are kept, and each is loaded once', async () => {
  const { scenes, loads } = openWindow();
  scenes.keep([0, 1]);
  scenes.keep([0, 1]);
  assert.deepEqual(loads.map((load) => load.sceneIndex), [0, 1]);
  assert.deepEqual(scenes.at(0), { state: 'loading' });
  loads[0]?.finish('first');
  await settle();
  assert.deepEqual(scenes.at(0), { state: 'ready', media: 'first' });
  scenes.keep([1, 2]);
  assert.deepEqual(loads.map((load) => load.sceneIndex), [0, 1, 2]);
  assert.deepEqual(scenes.at(0), { state: 'loading' }, 'no longer held');
  assert.equal(loads[1]?.signal.aborted, false);
});

test('a load that is no longer wanted is stopped, and its late answer is not used', async () => {
  const { scenes, loads, settledCount } = openWindow();
  scenes.keep([0]);
  scenes.keep([5]);
  assert.equal(loads[0]?.signal.aborted, true);
  scenes.keep([0]);
  loads[0]?.finish('old');
  await settle();
  assert.deepEqual([scenes.at(0), settledCount()], [{ state: 'loading' }, 0]);
  loads[2]?.finish('new');
  await settle();
  assert.deepEqual([scenes.at(0), settledCount()], [{ state: 'ready', media: 'new' }, 1]);
  scenes.keep([]);
  assert.deepEqual(scenes.at(0), { state: 'loading' });
});

test('a load that failed says why, and is tried again only when asked', async () => {
  const { scenes, loads } = openWindow();
  scenes.keep([0]);
  loads[0]?.fail(new Error('The picture could not be loaded.'));
  await settle();
  scenes.keep([0]);
  assert.deepEqual(scenes.at(0), { state: 'failed', problem: 'The picture could not be loaded.' });
  assert.equal(loads.length, 1);
  assert.equal(loads[0]?.signal.aborted, true, 'what it had begun is ended');
  scenes.forgetFailed();
  scenes.keep([0]);
  assert.equal(loads.length, 2);
});

test('a loaded scene that lacks something is loaded again, and the new load gets what there was', async () => {
  const { scenes, loads } = openWindow();
  scenes.keep([0, 1]);
  loads[0]?.finish('whole');
  loads[1]?.finish('half');
  await settle();
  scenes.reload((media) => media === 'half');
  assert.deepEqual(loads.map((load) => [load.sceneIndex, load.earlier]), [[0, null], [1, null], [1, 'half']]);
  assert.deepEqual(loads.map((load) => load.signal.aborted), [false, true, false]);
  assert.deepEqual([scenes.at(0).state, scenes.at(1).state], ['ready', 'loading']);
});
