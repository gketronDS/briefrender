import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { listVoiceFiles } from './voice-places.ts';

const scratch = await realpath(await mkdtemp(join(tmpdir(), 'briefrender-voice-places-')));
after(() => rm(scratch, { recursive: true, force: true }));

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(scratch, 'job-'));
});

async function write(...paths: string[]): Promise<void> {
  for (const path of paths) {
    await mkdir(dirname(join(folder, path)), { recursive: true });
    await writeFile(join(folder, path), path);
  }
}

test('every file of the voice is listed, in capitals too, and no other file', async () => {
  assert.deepEqual(await listVoiceFiles(folder), []);
  const files = ['Paid-Voice-s2.mp3', 'Voice/ElevenLabs/s1.mp3', 'paid-voice-s1.mp3', 'voice/elevenlabs/s1.mp3', 'voice/notes.txt', 'voice/scn_01.wav'];
  await write(...files, 'voice/.DS_Store', 'voice.json', 'deck.json', 'assets/voice/a.png', 'voices/a.wav');
  await mkdir(join(folder, 'voice/silence'));
  assert.deepEqual(await listVoiceFiles(folder), files);
});

test('a voice folder that cannot be looked through is listed itself; a link inside it is', async () => {
  await write('voice/a.wav');
  await symlink(join(folder, 'voice/a.wav'), join(folder, 'voice/link.wav'));
  assert.deepEqual(await listVoiceFiles(folder), ['voice/a.wav', 'voice/link.wav']);
  await rm(join(folder, 'voice'), { recursive: true });
  await symlink(scratch, join(folder, 'voice'));
  assert.deepEqual(await listVoiceFiles(folder), ['voice/']);
  await rm(join(folder, 'voice'));
  await symlink(join(scratch, 'gone'), join(folder, 'voice'));
  assert.deepEqual(await listVoiceFiles(folder), ['voice/']);
  await rm(join(folder, 'voice'));
  await write('voice');
  assert.deepEqual(await listVoiceFiles(folder), ['voice/']);
});
