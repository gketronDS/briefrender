import assert from 'node:assert/strict';
import { test } from 'node:test';
import { voiceEntry, voiceJsonText } from '../testing/sample-voice.ts';
import type { LocalFile } from './deck-files.ts';
import { sha256Hex } from './document-text.ts';
import { MAX_FILE_BYTES, MAX_FILES } from './prepare-version.ts';
import { prepareVoice } from './prepare-voice.ts';
import type { PreparedVoice } from './prepare-voice.ts';

const localFile = (path: string, mediaType = 'audio/mpeg'): LocalFile => (
  { path, sourcePath: `job/${path}`, sha256: sha256Hex(path), sizeBytes: 3, mediaType });
const SOUND = localFile('voice/elevenlabs/s1-0a.mp3');
const TIMES = localFile('voice/elevenlabs/s1-0a.json', 'application/json');
const PAID_ENTRY = voiceEntry('s1', SOUND, { driver: 'elevenlabs', timing_file: TIMES.path });

function ready(voiceText: string, files: LocalFile[]): PreparedVoice {
  const result = prepareVoice({ voiceText, files });
  assert.ok(result.status === 'ready', JSON.stringify(result));
  return result.prepared;
}

function refusal(voiceText: string, files: LocalFile[] = [SOUND, TIMES]): string {
  const result = prepareVoice({ voiceText, files });
  return result.status === 'refused' ? `${result.refusal.code}: ${result.refusal.message}` : 'ready';
}

test('the text is kept as it was written, with the files it names, and the others are named', () => {
  const voiceText = `${voiceJsonText([PAID_ENTRY]).replaceAll('  ', '\t')}\n\n`;
  const unused = [localFile('voice/s1.wav', 'audio/wav'), localFile('voice/elevenlabs/s1-0b.mp3'), localFile('paid-voice-s1-0c.json', 'application/json')];
  assert.deepEqual(ready(voiceText, [...unused, SOUND, TIMES]), {
    voiceText, voiceSha256: sha256Hex(voiceText), files: [SOUND, TIMES], leftOut: [], notNamed: unused.map((file) => file.path),
  });
});

test('a file that two scenes use is kept once', () => {
  assert.deepEqual(ready(voiceJsonText([PAID_ENTRY, { ...PAID_ENTRY, scene_id: 's2' }]), [SOUND, TIMES]).files, [SOUND, TIMES]);
});

test('a recording outside voice/ is kept, and so is a paid clip in the folder itself', () => {
  const recording = localFile('recordings/Ann 1.WAV', 'audio/wav');
  const paid = localFile('paid-voice-s2-0b.mp3');
  const paidTimes = localFile('paid-voice-s2-0b.json', 'application/json');
  const entries = [voiceEntry('s1', recording), voiceEntry('s2', paid, { timing_file: paidTimes.path })];
  assert.deepEqual(ready(voiceJsonText(entries), [recording, paid, paidTimes]).files, [recording, paid, paidTimes]);
});

test('word times that are missing or damaged do not keep the paid sound from being saved', () => {
  for (const files of [[SOUND], [SOUND, { ...TIMES, mediaType: 'application/octet-stream' }]]) {
    const { files: kept, leftOut, notNamed } = ready(voiceJsonText([PAID_ENTRY, { ...PAID_ENTRY, scene_id: 's2' }]), files);
    assert.deepEqual([kept, leftOut, notNamed], [[SOUND], [TIMES.path], []]);
  }
});

test('a path that could take the place of a document or leave the folder is refused', () => {
  const plan = localFile('plan.json', 'application/json');
  assert.equal(
    refusal(voiceJsonText([voiceEntry('s1', plan)]), [plan]),
    'unsafe_file_path: voice.json names the sound file "plan.json", which is not the path of a sound file inside the folder.',
  );
  assert.match(refusal(voiceJsonText([{ ...PAID_ENTRY, timing_file: plan.path }]), [SOUND, plan]), /^unsafe_file_path: .*"plan\.json" for word times/);
});

test('a path or a name that is too long to be saved or copied out is refused', () => {
  const saves = (path: string): string => refusal(voiceJsonText([voiceEntry('s1', localFile(path))]), [localFile(path)]);
  const folders = `${'f'.repeat(99)}/`.repeat(4); // 400 characters
  assert.equal(saves(`${folders}${'a'.repeat(96)}.mp3`), 'ready');
  assert.match(saves(`${folders}${'a'.repeat(97)}.mp3`), /^unsafe_file_path: voice\.json names the file "f+.*", whose path is longer than 500 characters, so it cannot be saved\.$/);
  // 255 bytes; an é has two.
  assert.equal(saves(`voice/${'é'.repeat(125)}a.mp3`), 'ready');
  assert.match(saves(`voice/${'é'.repeat(126)}.mp3`), /^unsafe_file_path: .* which has a name of more than 255 bytes, so no disk could take it\.$/);
  assert.match(saves(`${'é'.repeat(128)}/a.mp3`), /^unsafe_file_path: .* more than 255 bytes/);
  const times = localFile(`voice/${'a'.repeat(251)}.json`, 'application/json');
  assert.match(refusal(voiceJsonText([{ ...PAID_ENTRY, timing_file: times.path }]), [SOUND, times]), /^unsafe_file_path: .* more than 255 bytes/);
});

test('two files that some disk could not hold beside each other are refused', () => {
  const pairs = [
    ['voice/S1.wav', 'voice/s1.wav'],
    ['voice/\u00e9.wav', 'voice/e\u0301.wav'],
    ['voice/a.wav', 'voice/a.wav/b.wav'],
    ['voice/A.wav/b.wav', 'voice/a.wav'],
  ];
  for (const paths of pairs) {
    const files = paths.map((path) => localFile(path));
    const message = refusal(voiceJsonText(files.map((file, index) => voiceEntry(`s${index}`, file))), files);
    assert.match(message, /^unsafe_file_path: voice\.json names the files ".*" and ".*", which not every disk can hold beside each other\.$/);
  }
  const neighbours = ['voice/a.wav', 'voice/a.wav2.wav', 'voice/a/b.wav'].map((path) => localFile(path));
  assert.equal(refusal(voiceJsonText(neighbours.map((file, index) => voiceEntry(`s${index}`, file))), neighbours), 'ready');
});

test('sound of an unknown kind is kept as a plain file, and does not hold back the paid clips', () => {
  const unknown = localFile('voice/s2.mp3', 'application/octet-stream');
  const text = voiceJsonText([PAID_ENTRY, voiceEntry('s2', unknown)]);
  // Whatever else a caller says it is: only the types of sound are repeated to a browser.
  for (const mediaType of ['application/octet-stream', 'text/html', 'application/json']) {
    assert.deepEqual(ready(text, [SOUND, TIMES, { ...unknown, mediaType }]).files, [SOUND, TIMES, unknown]);
  }
});

test('a sound file that is missing or changed is refused by name', () => {
  const text = voiceJsonText([PAID_ENTRY]);
  assert.equal(refusal(text, [TIMES]), 'file_missing: The file "voice/elevenlabs/s1-0a.mp3", which voice.json names, is missing.');
  assert.match(refusal(text, [{ ...SOUND, sha256: 'f'.repeat(64) }]), /^file_changed: The file "voice\/elevenlabs\/s1-0a\.mp3" is not the one voice\.json describes/);
  assert.match(refusal(text, [SOUND, TIMES, SOUND]), /^invalid_document: The file ".*" is listed twice/);
  assert.match(refusal(text, [{ ...SOUND, sizeBytes: MAX_FILE_BYTES + 1 }]), /^too_large: The file/);
});

test('a voice.json that is not one is refused in one plain sentence', () => {
  assert.equal(refusal('{"format": NaN}'), 'invalid_document: voice.json is not valid JSON, so it cannot be saved.');
  assert.match(refusal('[]'), /^invalid_document: voice\.json does not hold a JSON object/);
  assert.match(refusal('{"format": "other", "scenes": []}'), /^invalid_document: voice\.json does not have the expected shape; .* "format"\.$/);
  assert.equal(refusal(voiceJsonText([])), 'invalid_document: voice.json names no scenes, so there is no voice to save.');
  assert.match(refusal(voiceJsonText([{ ...PAID_ENTRY, sha256: 'x' }])), /"scenes\.0\.sha256"/);
  assert.match(refusal(`{"extra": ${'['.repeat(10_000)}${']'.repeat(10_000)}}`), /^invalid_document: voice\.json is nested/);
  assert.match(refusal(voiceJsonText([{ ...PAID_ENTRY, voice: 'x'.repeat(1_000_000) }])), /^too_large: voice\.json is larger than 1 MB/);
  assert.match(refusal(voiceJsonText([{ ...PAID_ENTRY, voice: 'Ann' }]).replace('Ann', '\ud800')), /^invalid_document: voice\.json holds half a character/);
  const many = Array.from({ length: MAX_FILES + 1 }, (_, index) => localFile(`voice/${index}.mp3`));
  assert.match(refusal(voiceJsonText(many.map((file) => ({ file: file.path, sha256: file.sha256 }))), many), /^too_many_files: .* 2001 files/);
});
