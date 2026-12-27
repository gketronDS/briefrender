// Playing, pausing and jumping, with a clock that the test moves. Sound begins 0.12 s after Play.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeFakePlayer, videoOf } from './testing/fake-player.ts';

async function openPlayer() {
  const fake = makeFakePlayer();
  fake.player.setVideo(videoOf('v', [['a', 30], ['b', 60], ['c', 30]]));
  await fake.finishLoads();
  return fake;
}

test('the first frame is shown when it is loaded, and nothing plays by itself', async () => {
  const fake = makeFakePlayer();
  fake.player.setVideo(videoOf('v', [['a', 30], ['b', 60], ['c', 30]]));
  assert.deepEqual([fake.drawn, fake.player.state().isLoading], [[], true]);
  assert.deepEqual(fake.loads.map((load) => load.sceneIndex), [0, 1]);
  await fake.finishLoads();
  fake.moveClock(5);
  assert.deepEqual(fake.drawn, ['v1:0']);
  assert.deepEqual([fake.sounds(), fake.player.state().isPlaying], [[], false]);
});

test('each clip starts on the first frame of its scene, and the clock gives the frame', async () => {
  const fake = await openPlayer();
  fake.player.play();
  assert.deepEqual(fake.sounds(), ['v1@10.12+0.00', 'v2@11.12+0.00']);
  fake.moveClock(0.12 + 0.51);
  assert.equal(fake.drawn.at(-1), 'v1:15');
  fake.moveClock(0.001);
  assert.equal(fake.drawn.length, 2, 'a frame is drawn once');
  fake.moveClock(0.5);
  assert.equal(fake.drawn.at(-1), 'v2:30');
  await fake.finishLoads();
  assert.deepEqual(fake.sounds(), ['v1@10.12+0.00', 'v2@11.12+0.00', 'v3@13.12+0.00']);
});

test('the picture waits for the loudspeaker', async () => {
  const fake = await openPlayer();
  fake.clock.latency = 0.2;
  fake.player.play();
  fake.moveClock(0.12 + 0.51);
  assert.equal(fake.drawn.at(-1), 'v1:9');
  fake.clock.latency = 0.3;
  fake.moveClock(0.01);
  assert.equal(fake.player.state().frame, 9, 'never back');
});

test('when the next scene is not loaded, the clock stops there until it is', async () => {
  const fake = makeFakePlayer();
  fake.player.setVideo(videoOf('v', [['a', 30], ['b', 60]]));
  const [first, second] = fake.loads;
  await first?.finish();
  fake.player.play();
  // Much later, as after a while in a hidden tab.
  fake.moveClock(60);
  assert.deepEqual([fake.player.state().frame, fake.player.state().isLoading, fake.player.state().isPlaying], [30, true, true]);
  fake.moveClock(5);
  assert.equal(fake.player.state().frame, 30);
  await second?.finish();
  assert.deepEqual([fake.drawn.at(-1), fake.sounds()], ['v2:30', ['v2@75.12+0.00']]);
});

test('a scene that is loaded just too late for its first frame is not started in the past', async () => {
  const fake = makeFakePlayer();
  fake.clock.latency = 0.5;
  fake.player.setVideo(videoOf('v', [['a', 30], ['b', 60]]));
  const [first, second] = fake.loads;
  await first?.finish();
  fake.player.play();
  fake.moveClock(1.3);
  await second?.finish();
  assert.deepEqual(fake.sounds(), ['v1@10.12+0.00']);
  fake.moveClock(0.4);
  assert.deepEqual([fake.player.state().frame, fake.sounds()], [30, ['v2@11.82+0.00']]);
});

test('at the end it stops on the last frame, and Play begins again', async () => {
  const fake = await openPlayer();
  fake.player.seek(110);
  await fake.finishLoads();
  fake.player.play();
  assert.deepEqual(fake.sounds(), ['v3@10.12+0.67']);
  fake.moveClock(3);
  assert.deepEqual([fake.drawn.at(-1), fake.player.state().isPlaying, fake.sounds()], ['v3:119', false, []]);
  fake.player.play();
  assert.equal(fake.player.state().frame, 0);
});
