import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isSoundPath, isTimingPath } from './voice-paths.ts';

test('sound may lie wherever a recording can be used', () => {
  for (const path of ['voice/s1.wav', 'voice/say/s1-0a.aiff', 'voice/elevenlabs/s1-0a.mp3', 'paid-voice-s1-0a.mp3', 'recordings/Ann 1.M4A', 'ann.wav', 'voice/assets/a.wav', 'my-assets/a.wav']) {
    assert.ok(isSoundPath(path), path);
    assert.ok(!isTimingPath(path), path);
  }
});

test('word times lie where the voice command writes them', () => {
  for (const path of ['voice/elevenlabs/s1-0a.json', 'paid-voice-s1-0a.json']) {
    assert.ok(isTimingPath(path), path);
    assert.ok(!isSoundPath(path), path);
  }
});

test('no path takes the place of a document or a picture, or leaves the folder', () => {
  const documents = ['deck.json', 'plan.json', 'voice.json', 'Voice.json', 'project.json', 'recordings/a.json', 'paid-voice-a/b.json'];
  const foldersInTheWay = ['plan.json/a.wav', 'Deck.JSON.lock/a.wav', 'voice/a.json/b.json'];
  // To a Mac, a long s is an s and a joiner is nothing.
  const alikeOnSomeDisks = ['plan.j\u017fon/a.wav', 'plan.js\u200con/a.wav', 'a\u017f\u017fets/a.wav'];
  const withThePictures = ['assets/a.wav', 'ASSETS/a.wav', 'Assets/a.png/a.wav'];
  const outside = ['../a.wav', '/a.wav', 'voice/../a.wav', 'voice/../plan.json', 'voice\\a.wav', 'c:a.wav'];
  const unusable = ['', 'voice/', 'voice/a.html', 'voice/a.mp4', 'a\0.wav', 'voice/a\0.json', '\ud800.wav', 'voice/\ud800.json'];
  for (const path of [...documents, ...foldersInTheWay, ...alikeOnSomeDisks, ...withThePictures, ...outside, ...unusable]) {
    assert.deepEqual([isSoundPath(path), isTimingPath(path)], [false, false], JSON.stringify(path));
  }
});
