import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { OpenedFile } from '../../../packages/server/src/projects/open-project.ts';
import { isPaidClipPath } from '../../../packages/server/src/projects/voice-paths.ts';
import { writeLocalFile } from '../../../packages/server/src/testing/sample-project.ts';
import { choosePlaces, withoutKeptCopies } from './newest-copies.ts';
import { readFolderVoice } from './voice-in-folder.ts';

const SOUND = 'voice/elevenlabs/s1.mp3';
const COPY = 'voice/elevenlabs/newest/s1.mp3';
const folder = await realpath(await mkdtemp(join(tmpdir(), 'briefrender-newest-copies-')));
after(() => rm(folder, { recursive: true, force: true }));

test('a copy lies in a folder beside the clip, where nothing takes it for one', () => {
  const places = choosePlaces([SOUND, 'voice/elevenlabs/s1.json', 'paid-voice-s2.mp3'], [SOUND]);
  assert.deepEqual(places, [COPY, 'voice/elevenlabs/newest/s1.json', 'newest/paid-voice-s2.mp3']);
  assert.deepEqual(places.filter(isPaidClipPath), []);
});

test('a copy never takes the place of another file, on any disk', () => {
  const written = ['voice/elevenlabs/Newest/S1.mp3', 'voice/elevenlabs/newest-2/s1.mp3/own.mp3'];
  assert.deepEqual(choosePlaces([SOUND, 'voice/elevenlabs/S1.mp3'], written), ['voice/elevenlabs/newest-3/s1.mp3', 'voice/elevenlabs/newest-4/S1.mp3']);
});

test('only a copy that is still the newest file of its clip counts as kept', async () => {
  const { sha256, sizeBytes, mediaType } = await writeLocalFile(folder, COPY, 'ID3 edited');
  await writeLocalFile(folder, 'voice/elevenlabs/newest-2/s1.mp3', 'ID3 edited again');
  await writeLocalFile(folder, 'voice/elevenlabs/newest/s2.mp3', 'ID3 of no clip');
  await writeLocalFile(folder, 'voice/own.mp3', 'ID3 edited');
  const newest: OpenedFile = { path: SOUND, object: { key: sha256, sha256, sizeBytes, mediaType } };
  const { clips, leftBehind } = await readFolderVoice(folder);
  assert.deepEqual(clips, []);
  const others = ['voice/elevenlabs/newest-2/s1.mp3', 'voice/elevenlabs/newest/s2.mp3', 'voice/own.mp3'];
  assert.deepEqual(leftBehind, [...others.slice(0, 1), COPY, ...others.slice(1)]);
  assert.deepEqual(await withoutKeptCopies(folder, leftBehind, [newest]), others);
  assert.deepEqual(await withoutKeptCopies(folder, leftBehind, []), leftBehind);
});
