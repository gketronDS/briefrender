// Playing, pausing and jumping, with a clock that the test moves. Sound begins 0.12 s after Play.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeFakePlayer, makeStageFace, videoOf } from './testing/fake-player.ts';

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

// ── Pausing and jumping ──────────────────────────────────────────────────────

test('Pause ends every sound, and pressing quickly leaves one run', async () => {
  const fake = await openPlayer();
  fake.player.play();
  fake.moveClock(0.12 + 0.51);
  fake.player.pause();
  assert.deepEqual([fake.sounds(), fake.player.state().frame], [[], 15]);
  fake.player.play();
  fake.player.play();
  fake.player.pause();
  fake.player.play();
  assert.deepEqual(fake.sounds(), ['v1@10.75+0.50', 'v2@11.25+0.00']);
});

test('a jump inside a scene starts its clip as far in, and ends the sound before', async () => {
  const fake = await openPlayer();
  fake.player.play();
  for (const frame of [40, 50, 45]) {
    fake.player.seek(frame);
  }
  await fake.finishLoads();
  assert.deepEqual(fake.sounds(), ['v2@10.12+0.50', 'v3@11.62+0.00']);
  assert.equal(fake.drawn.at(-1), 'v2:45');
  fake.player.seek(-5);
  assert.equal(fake.player.state().frame, 0);
  fake.player.seek(5_000);
  assert.equal(fake.player.state().frame, 119);
});

test('a jump while a scene loads: the late scene is neither shown nor heard', async () => {
  const fake = makeFakePlayer();
  fake.player.setVideo(videoOf('v', [['a', 30], ['b', 60], ['c', 30], ['d', 30]]));
  const [first] = fake.loads.splice(0);
  fake.player.play();
  fake.player.seek(130);
  assert.equal(first?.isAborted(), true);
  await first?.finish();
  assert.deepEqual([fake.drawn, fake.sounds()], [[], []]);
  await fake.finishLoads();
  assert.deepEqual([fake.drawn, fake.sounds()], [['v4:130'], ['v4@10.12+0.33']]);
});

test('no more than two scenes are held at any time', async () => {
  const fake = makeFakePlayer();
  fake.player.setVideo(videoOf('v', Array.from({ length: 60 }, (_, index) => [`s${index}`, 30])));
  const everyLoad = [...fake.loads];
  fake.player.play();
  for (let step = 0; step < 100; step += 1) {
    fake.moveClock(0.3);
    everyLoad.push(...fake.loads.filter((load) => !everyLoad.includes(load)));
    assert.ok(everyLoad.filter((load) => !load.isAborted()).length <= 2);
    await fake.finishLoads();
  }
  assert.ok(fake.player.state().frame > 600);
});

// ── Trouble, and another video ───────────────────────────────────────────────

test('a scene that cannot be shown clears the picture and stops; Play tries again', async () => {
  const fake = makeFakePlayer();
  fake.player.setVideo(videoOf('v', [['a', 30], ['b', 60]]));
  const [first, second] = fake.loads.splice(0);
  await first?.finish();
  await second?.fail('The picture of scene 2 could not be loaded.');
  assert.equal(fake.player.state().problem, null, 'not before the scene is reached');
  fake.player.play();
  fake.loads.splice(0).forEach((load) => void load.fail('The picture of scene 2 could not be loaded.'));
  fake.moveClock(2);
  await Promise.resolve();
  const { frame, isPlaying, problem } = fake.player.state();
  assert.deepEqual([frame, isPlaying, problem, fake.drawn.at(-1)], [30, false, 'The picture of scene 2 could not be loaded.', 'nothing']);
  fake.player.play();
  await fake.finishLoads();
  assert.deepEqual([fake.drawn.at(-1), fake.sounds().length], ['v2:30', 1]);
});

test('a scene without a clip is silent, and says so', async () => {
  const fake = makeFakePlayer();
  fake.player.setVideo(videoOf('v', [['a', 30]]));
  await fake.loads[0]?.finish({ clip: null, soundProblem: 'Not playable here.' });
  fake.player.play();
  assert.deepEqual([fake.sounds(), fake.player.state().soundProblem], [[], 'Not playable here.']);
});

test('Play asks again for a clip that could not be fetched, and keeps the picture meanwhile', async () => {
  const fake = makeFakePlayer();
  fake.player.setVideo(videoOf('v', [['a', 30], ['b', 60]]));
  const [first, second] = fake.loads.splice(0);
  await first?.finish({ clip: null, soundProblem: 'Not fetched.', isClipMissing: true });
  await second?.finish({ clip: null, soundProblem: 'Not playable here.' });
  fake.player.play();
  assert.deepEqual(fake.loads.map((load) => [load.sceneIndex, load.knownSlide]), [[0, 'v1']]);
  assert.deepEqual([fake.drawn, fake.player.state().isLoading], [['v1:0'], true]);
  await fake.finishLoads();
  assert.deepEqual([fake.sounds(), fake.player.state().soundProblem], [['v1@10.12+0.00'], null]);
});

test('the same video again changes nothing; another one pauses at the same place', async () => {
  const fake = await openPlayer();
  fake.player.play();
  fake.moveClock(0.12 + 1.5);
  await fake.finishLoads();
  const sounds = fake.sounds();
  fake.player.setVideo(videoOf('v', [['a', 30], ['b', 60], ['c', 30]]));
  assert.equal(fake.sounds(), sounds);
  assert.equal(fake.player.state().isPlaying, true);

  fake.player.setVideo(videoOf('w', [['new', 90], ['b', 60]]));
  assert.deepEqual([fake.sounds(), fake.player.state().isPlaying, fake.player.state().frame], [[], false, 105]);
  await fake.finishLoads();
  assert.equal(fake.drawn.at(-1), 'w2:105');
});

test('a video that is gone for a while comes back at the same place', async () => {
  const fake = await openPlayer();
  fake.player.seek(40);
  await fake.finishLoads();
  fake.player.setVideo(null);
  fake.player.play();
  assert.deepEqual([fake.drawn.at(-1), fake.player.state().isPlaying, fake.player.state().isLoading], ['nothing', false, false]);
  fake.player.setVideo(videoOf('x', [['b', 60]]));
  assert.equal(fake.player.state().frame, 10);
});

// ── Sound that does not start ────────────────────────────────────────────────

test('when the sound does not start, it says that it waits, then gives up; Play tries again', async () => {
  const fake = await openPlayer();
  fake.wall.isStuck = true;
  fake.player.play();
  const seen = () => [fake.player.state().isPlaying, fake.player.state().soundStart];
  fake.moveClock(0.5);
  assert.deepEqual(seen(), [true, 'fine'], 'a short wait is not worth a word');
  fake.moveClock(1);
  assert.deepEqual(seen(), [true, 'late']);
  fake.moveClock(3);
  assert.deepEqual([...seen(), fake.sounds()], [false, 'failed', []]);
  // It says so until the next press.
  fake.player.seek(40);
  assert.deepEqual(seen(), [false, 'failed']);
  fake.wall.isStuck = false;
  fake.player.play();
  fake.moveClock(0.2);
  assert.deepEqual(seen(), [true, 'fine']);
});

test('sound that starts late is no failure, however long it then plays', async () => {
  const fake = await openPlayer();
  fake.wall.isStuck = true;
  fake.player.play();
  fake.moveClock(2);
  fake.wall.isStuck = false;
  for (let step = 0; step < 10; step += 1) {
    fake.moveClock(0.1);
  }
  // As after the computer has slept: the wall clock went on, the sound's clock did not.
  fake.wall.isStuck = true;
  fake.moveClock(3600);
  assert.deepEqual([fake.player.state().isPlaying, fake.player.state().soundStart], [true, 'fine']);
});

test('it gives up while a scene is still loading too, but not after Pause', async () => {
  const fake = makeFakePlayer();
  fake.player.setVideo(videoOf('v', [['a', 30]]));
  fake.wall.isStuck = true;
  fake.player.play();
  fake.moveClock(2);
  fake.player.pause();
  fake.moveClock(9);
  assert.equal(fake.player.state().soundStart, 'fine');
  fake.player.play();
  fake.moveClock(5);
  assert.deepEqual([fake.player.state().isPlaying, fake.player.state().soundStart], [false, 'failed']);
});

test('a browser that has no sound at all says so at once', async () => {
  const fake = await openPlayer();
  fake.sound.failure = new Error('no sound here');
  fake.player.play();
  assert.deepEqual([fake.player.state().isPlaying, fake.player.state().soundStart, fake.sounds()], [false, 'failed', []]);
  fake.sound.failure = null;
  fake.player.play();
  assert.deepEqual([fake.player.state().isPlaying, fake.player.state().soundStart], [true, 'fine']);
});

// ── The speaker's face ───────────────────────────────────────────────────────

// Two scenes of 30 frames, whose cameras took 20 pictures each.
async function openFaces() {
  const fake = makeFakePlayer();
  fake.player.setVideo(videoOf('v', [['a', 30, 20], ['b', 30, 20], ['c', 30]]));
  const [first, second] = fake.loads.splice(0);
  assert.ok(first !== undefined && second !== undefined);
  const faces = [first, second].map((load) => makeStageFace(load.onFaceChange));
  const [one, two] = faces;
  assert.ok(one !== undefined && two !== undefined);
  one.change(0);
  two.change(0);
  await first.finish({ face: one.face });
  await second.finish({ face: two.face });
  return { fake, one, two };
}

test('a frame is drawn again when only its camera picture is another one', async () => {
  const { fake, one, two } = await openFaces();
  assert.deepEqual(fake.drawn, ['v1+face0:0']);
  fake.player.seek(10);
  assert.deepEqual(one.wishes.at(-1), { pictureIndex: 10, soundAt: null });
  one.change(10);
  one.change(10);
  two.change(5);
  assert.deepEqual(fake.drawn, ['v1+face0:0', 'v1+face0:10', 'v1+face10:10']);
  // The camera took no picture for the last frames.
  fake.player.seek(29);
  assert.equal(one.wishes.at(-1)?.pictureIndex, 19);
});

test('the faces of this scene and the next one are told where the sound is', async () => {
  const { fake, one, two } = await openFaces();
  fake.player.play();
  fake.moveClock(0.12 + 0.51);
  const soundIn = (face: typeof one) => [face.wishes.at(-1)?.pictureIndex, face.wishes.at(-1)?.soundAt?.toFixed(2)];
  assert.deepEqual([soundIn(one), soundIn(two)], [[15, '0.51'], [0, '-0.49']]);
  one.change(15);
  assert.equal(fake.drawn.at(-1), 'v1+face0:15', 'the next picture of the screen draws it');
  fake.moveClock(0.001);
  assert.equal(fake.drawn.at(-1), 'v1+face15:15');
  fake.moveClock(0.5);
  assert.deepEqual([fake.drawn.at(-1), soundIn(two)], ['v2+face0:30', [0, '0.01']]);
  fake.player.pause();
  assert.deepEqual(two.wishes.at(-1), { pictureIndex: 0, soundAt: null });
});

test('a scene begins to load at the camera picture that it needs first', async () => {
  const fake = makeFakePlayer();
  fake.player.setVideo(videoOf('v', [['a', 30, 20], ['b', 30, 20], ['c', 30]]));
  fake.loads.splice(0);
  fake.player.seek(68);
  fake.player.seek(35);
  assert.deepEqual(fake.loads.map((load) => [load.sceneIndex, load.pictureIndex]), [[2, 0], [1, 5]]);
});

test('a face that fails while it plays is no longer drawn, and Play asks for it again', async () => {
  const { fake, one } = await openFaces();
  fake.player.play();
  fake.moveClock(0.2);
  one.change(null, { sentence: 'Not loaded.', canTryAgain: true });
  fake.moveClock(0.001);
  assert.deepEqual([fake.drawn.at(-1), fake.player.state().faceProblem, fake.player.state().isPlaying], ['v1:2', 'Not loaded.', true]);
  fake.player.pause();
  fake.player.play();
  assert.deepEqual(fake.loads.map((load) => [load.sceneIndex, load.knownSlide, load.pictureIndex]), [[0, 'v1', 2]]);
});

test('a face that this browser cannot play is not asked for again', async () => {
  const { fake, one } = await openFaces();
  one.change(null, { sentence: 'Not playable here.', canTryAgain: false });
  assert.deepEqual([fake.drawn.at(-1), fake.player.state().faceProblem], ['v1:0', 'Not playable here.']);
  fake.player.play();
  assert.equal(fake.loads.length, 0);
});
