import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LocalFile } from './deck-files.ts';
import { sha256Hex } from './document-text.ts';
import { choosePaidClips } from './paid-clip-files.ts';
import { MAX_FILE_BYTES } from './prepare-version.ts';

const localFile = (path: string, mediaType = 'audio/mpeg'): LocalFile => (
  { path, sourcePath: `job/${path}`, sha256: sha256Hex(path), sizeBytes: 3, mediaType });
const SOUND = localFile('voice/elevenlabs/s1-0a.mp3');
const RECORD = localFile('voice/elevenlabs/s1-0a.json', 'application/json');

test('takes the paid clips and their records from both places, and no other file', () => {
  const second = [localFile('paid-voice-s1-0a.json', 'application/json'), localFile('paid-voice-s1-0a.mp3')];
  const others = ['voice/s1.mp3', 'voice/say/s1.aiff', 'plan.json', 'voice-cost.json', 'voice/elevenlabs/.DS_Store', 'recordings/paid-voice-s1.mp3'];
  // By path, so that the order in which a folder is read does not matter.
  assert.deepEqual(choosePaidClips([SOUND, ...others.map((path) => localFile(path)), ...second, RECORD]), { clips: [...second, RECORD, SOUND], leftOut: [] });
});

test('a clip is taken as it is: without a record, with a damaged one, or of an unknown kind', () => {
  const plain = 'application/octet-stream';
  assert.deepEqual(choosePaidClips([SOUND]).clips, [SOUND]);
  for (const mediaType of [plain, 'text/html', 'audio/mpeg']) {
    assert.deepEqual(choosePaidClips([{ ...RECORD, mediaType }]).clips, [{ ...RECORD, mediaType: plain }], mediaType);
  }
  for (const mediaType of [plain, 'text/html', 'application/json']) {
    assert.deepEqual(choosePaidClips([{ ...SOUND, mediaType }]).clips, [{ ...SOUND, mediaType: plain }], mediaType);
  }
});

test('a paid clip that cannot be kept is named, and does not hold back the others', () => {
  const paths = [
    'voice/elevenlabs/older/s1-0a.mp3', 'Voice/ElevenLabs/s1-0a.mp3', 'voice/elevenlabs/s1-0a.JSON', 'voice/elevenlabs/a\\b.mp3',
    `paid-voice-${'a'.repeat(250)}.mp3`, 'paid-voice-\ud800.mp3',
  ];
  const tooLarge = { ...localFile('paid-voice-s9.mp3'), sizeBytes: MAX_FILE_BYTES + 1 };
  const result = choosePaidClips([SOUND, ...paths.map((path) => localFile(path)), tooLarge]);
  assert.deepEqual([result.clips, [...result.leftOut].sort()], [[SOUND], [...paths, tooLarge.path].sort()]);
});
