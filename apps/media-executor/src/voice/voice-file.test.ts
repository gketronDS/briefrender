// What render accepts from voice.json, and every hostile or stale one it refuses.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { toneWav } from '../testing/audio.ts';
import { voicePlan } from '../testing/voice-plan.ts';
import { loadVoiceTrack } from './voice-file.ts';
import type { VoiceEntry } from './voice-file.ts';
import type { VoiceIssue } from './voice-issues.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-voice-file-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');
const plan = voicePlan([{ id: 'scn_01', text: 'Revenue climbs.' }, { id: 'scn_02', text: 'Costs fall.' }]);
const clipBytes = toneWav(440, 500);
const goodEntry: VoiceEntry = {
  scene_id: 'scn_01',
  file: 'voice/scn_01.wav',
  sha256: sha256(clipBytes),
  duration_ms: 500,
  driver: 'files',
  voice: null,
  narration_sha256: sha256('Revenue climbs.'),
};

async function jobWith(voiceJson: string): Promise<string> {
  const jobFolder = await mkdtemp(join(scratch, 'job-'));
  await mkdir(join(jobFolder, 'voice'));
  await writeFile(join(jobFolder, 'voice/scn_01.wav'), clipBytes);
  await writeFile(join(jobFolder, 'voice.json'), voiceJson);
  return jobFolder;
}

function voiceJson(...entries: unknown[]): string {
  return JSON.stringify({ format: 'briefrender-voice/1', scenes: entries });
}

async function onlyIssue(jobFolder: string): Promise<VoiceIssue> {
  const track = await loadVoiceTrack(jobFolder, plan);
  assert.ok(track.status === 'refused', JSON.stringify(track));
  assert.equal(track.issues.length, 1, JSON.stringify(track.issues));
  return track.issues[0] as VoiceIssue;
}

async function codeFor(change: Partial<Record<keyof VoiceEntry, unknown>>): Promise<string> {
  const issue = await onlyIssue(await jobWith(voiceJson({ ...goodEntry, ...change })));
  assert.ok(!issue.message.includes('\n') && issue.message.endsWith('.'), issue.message);
  return issue.code;
}

test('no voice.json is absent', async () => {
  assert.deepStrictEqual(await loadVoiceTrack(await mkdtemp(join(scratch, 'none-')), plan), { status: 'absent' });
});

test('a matching entry gives the scene its clip; a scene without one is left out', async () => {
  const track = await loadVoiceTrack(await jobWith(voiceJson(goodEntry)), plan);
  assert.ok(track.status === 'ready', JSON.stringify(track));
  assert.deepStrictEqual([...track.clips], [['scn_01', { path: 'voice/scn_01.wav', sha256: goodEntry.sha256, durationMs: 500 }]]);
});

test('a stale entry is refused and says to run voice again', async () => {
  const issue = await onlyIssue(await jobWith(voiceJson({ ...goodEntry, narration_sha256: sha256('An older text.') })));
  assert.deepStrictEqual(issue, {
    code: 'narration_changed',
    sceneId: 'scn_01',
    message: 'Scene "scn_01": its narration has changed since its audio was made; run the voice command again, or render with --no-voice.',
  });
  assert.equal(await codeFor({ scene_id: 'scn_09' }), 'unknown_scene');
  assert.equal(await codeFor({ sha256: 'a'.repeat(64) }), 'clip_changed');
  assert.equal(await codeFor({ file: 'voice/gone.wav' }), 'clip_missing');
});

test('a voice.json that is not a voice file is refused', async () => {
  const tooManyEntries = Array.from({ length: 61 }, () => goodEntry);
  const texts = ['', '[]', '{}', '['.repeat(200_000), voiceJson(goodEntry, goodEntry), voiceJson(...tooManyEntries), ' '.repeat(1_100_000)];
  for (const text of texts) {
    assert.equal((await onlyIssue(await jobWith(text))).code, 'voice_file_invalid', text.slice(0, 40));
  }
  assert.equal(await codeFor({ driver: 'paid' }), 'voice_file_invalid');
  assert.equal(await codeFor({ voice: 'x'.repeat(65) }), 'voice_file_invalid');
});
