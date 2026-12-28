import assert from 'node:assert/strict';
import { mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import type { LocalFile } from '../../../packages/server/src/projects/deck-files.ts';
import { writeLocalFile } from '../../../packages/server/src/testing/sample-project.ts';
import { voiceEntry, voiceJsonText } from '../../../packages/server/src/testing/sample-voice.ts';
import { readLocalFile } from './project-folder.ts';
import { readFolderVoice } from './voice-in-folder.ts';
import type { FolderVoice } from './voice-in-folder.ts';

const WAV = 'RIFF1234WAVEfmt ';
const scratch = await realpath(await mkdtemp(join(tmpdir(), 'briefrender-voice-in-folder-')));
after(() => rm(scratch, { recursive: true, force: true }));

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(scratch, 'job-'));
});

const write = (path: string, content: string) => writeLocalFile(folder, path, content);
const writeVoice = (...entries: Parameters<typeof voiceJsonText>[0]) => writeFile(join(folder, 'voice.json'), voiceJsonText(entries));
const paths = (files: LocalFile[]) => files.map((file) => file.path);

// What is said of it, for a voice that cannot be kept.
function problemOf({ track }: FolderVoice): { code: string; message: string } {
  assert.ok(track.status === 'refused', JSON.stringify(track));
  return { code: track.refusal.code, message: track.refusal.message.replaceAll(folder, 'JOB') };
}

test('a folder without a voice has nothing to keep, but its other sound is named', async () => {
  assert.deepEqual(await readFolderVoice(folder), { track: { status: 'none' }, clips: [], leftBehind: [] });
  await write('voice/scn_01.wav', WAV);
  assert.deepEqual((await readFolderVoice(folder)).leftBehind, ['voice/scn_01.wav']);
});

test('the voice comes with the files it names, wherever they lie, and with every paid clip', async () => {
  const recording = await write('recordings/one.wav', WAV);
  const paid = await write('voice/elevenlabs/s2.mp3', 'ID3 paid');
  await write('voice/elevenlabs/s2.json', '{}');
  await write('paid-voice-s3.mp3', 'ID3 not named');
  await write('voice/old-take.wav', WAV);
  await write('voice/elevenlabs/deeper/s4.mp3', 'ID3 too deep');
  await writeVoice(voiceEntry('s1', recording), voiceEntry('s2', paid, { timing_file: 'voice/elevenlabs/s2.json' }));
  const { track, clips, leftBehind } = await readFolderVoice(folder);
  assert.ok(track.status === 'ready', JSON.stringify(track));
  assert.deepEqual(track.prepared.files.map((file) => [file.path, file.mediaType]), [
    ['recordings/one.wav', 'audio/wav'], ['voice/elevenlabs/s2.mp3', 'audio/mpeg'], ['voice/elevenlabs/s2.json', 'application/json'],
  ]);
  assert.deepEqual(paths(clips), ['paid-voice-s3.mp3', 'voice/elevenlabs/s2.json', 'voice/elevenlabs/s2.mp3']);
  assert.deepEqual(leftBehind, ['voice/elevenlabs/deeper/s4.mp3', 'voice/old-take.wav']);
});

test('a voice that cannot be kept says why, is named, and does not hide the paid clips', async () => {
  const sound = await write('recordings/one.wav', WAV);
  await write('voice/elevenlabs/s2.mp3', 'ID3 paid');
  await writeVoice(voiceEntry('s1', { ...sound, sha256: 'a'.repeat(64) }));
  const changed = await readFolderVoice(folder);
  assert.equal(problemOf(changed).code, 'file_changed');
  assert.deepEqual([paths(changed.clips), changed.leftBehind], [['voice/elevenlabs/s2.mp3'], ['voice.json', 'recordings/one.wav']]);

  const outside = join(scratch, 'secret.wav');
  await writeFile(outside, WAV);
  await rm(sound.sourcePath);
  await symlink(outside, sound.sourcePath);
  assert.match(problemOf(await readFolderVoice(folder)).message, /^The file "recordings\/one\.wav" is a link that leads outside the job folder/);
  await rm(sound.sourcePath);
  assert.equal(problemOf(await readFolderVoice(folder)).code, 'file_missing');

  // Nothing but sound and word times is ever read, whatever voice.json names.
  await writeVoice(voiceEntry('s1', { ...sound, path: 'deck.json' }));
  assert.equal(problemOf(await readFolderVoice(folder)).code, 'unsafe_file_path');
  for (const text of ['{', '{}', 'null']) {
    await writeFile(join(folder, 'voice.json'), text);
    assert.equal(problemOf(await readFolderVoice(folder)).code, 'invalid_document', text);
  }
  await writeFile(join(folder, 'voice.json'), Buffer.from([0xff]));
  assert.deepEqual(problemOf(await readFolderVoice(folder)), { code: 'file_not_utf8', message: 'Cannot read voice: JOB/voice.json is not UTF-8 text; save it as UTF-8' });
});

test('a voice command that finishes while the folder is read is noticed', async () => {
  const [ann, bob] = [await write('voice/ann.wav', `${WAV}ann`), await write('voice/bob.wav', `${WAV}bob`)];
  await writeVoice(voiceEntry('s1', ann));
  const replacing: typeof readLocalFile = async (...input) => {
    const file = await readLocalFile(...input);
    await writeVoice(voiceEntry('s1', bob));
    return file;
  };
  const result = await readFolderVoice(folder, replacing);
  assert.equal(problemOf(result).message, 'voice.json changed while it was being read. Wait until no voice command is running, then save again.');
  assert.equal((await readFolderVoice(folder)).track.status, 'ready');
});

test('a paid clip that disappears while the folder is read is left out', async () => {
  const clip = await write('voice/elevenlabs/s1.mp3', 'ID3 paid');
  const vanishing: typeof readLocalFile = async (...input) => {
    await rename(clip.sourcePath, join(folder, 'elsewhere.mp3'));
    return readLocalFile(...input);
  };
  assert.deepEqual((await readFolderVoice(folder, vanishing)).clips, []);
});
