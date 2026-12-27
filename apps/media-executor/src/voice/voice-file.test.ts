// What render accepts from voice.json, and every hostile or stale one it refuses.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { toneWav } from '../testing/audio.ts';
import { voicePlan } from '../testing/voice-plan.ts';
import { loadVoiceTrack, MAX_CLIP_BYTES } from './voice-file.ts';
import type { VoiceEntry } from './voice-file.ts';
import type { VoiceIssue } from './voice-issues.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-voice-file-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');
const plan = voicePlan([{ id: 'scn_01', text: 'Revenue climbs.' }, { id: 'scn_02', text: ' ' }]);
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

test('a matching entry gives the scene its clip; a scene with no narration is left out', async () => {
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
  // Its entry names another scene, so scn_01 itself has none.
  const renamed = await loadVoiceTrack(await jobWith(voiceJson({ ...goodEntry, scene_id: 'scn_09' })), plan);
  assert.ok(renamed.status === 'refused');
  assert.deepStrictEqual(renamed.issues.map((found) => [found.code, found.sceneId]), [['unknown_scene', 'scn_09'], ['narration_without_audio', 'scn_01']]);
  assert.equal(await codeFor({ sha256: 'a'.repeat(64) }), 'clip_changed');
  assert.equal(await codeFor({ file: 'voice/gone.wav' }), 'clip_missing');
});

test('a scene with narration but no entry is refused, by name', async () => {
  const sentence = (sceneId: string): string => `Scene "${sceneId}": it has narration but no audio; run the voice command again, or render with --no-voice.`;
  // Words were added to a silent scene after the voice step.
  const wordsAdded = voicePlan([{ id: 'scn_01', text: 'Revenue climbs.' }, { id: 'scn_02', text: 'Costs fall.' }]);
  const partly = await loadVoiceTrack(await jobWith(voiceJson(goodEntry)), wordsAdded);
  assert.ok(partly.status === 'refused');
  assert.deepStrictEqual(partly.issues, [{ code: 'narration_without_audio', sceneId: 'scn_02', message: sentence('scn_02') }]);
  const empty = await loadVoiceTrack(await jobWith(voiceJson()), wordsAdded);
  assert.ok(empty.status === 'refused');
  assert.deepStrictEqual(empty.issues.map((issue) => issue.message), [sentence('scn_01'), sentence('scn_02')]);
});

test('a refusal still gives the clips that fit, with their notes', async () => {
  const threeScenes = voicePlan([{ id: 'scn_01', text: 'Revenue climbs.' }, { id: 'scn_02', text: 'Costs fall.' }, { id: 'scn_03', text: 'Profit grows.' }]);
  // A paid clip without its word times can be used, with a note. The next one is out of date.
  const fits = { ...goodEntry, driver: 'elevenlabs' };
  const outdated = { ...goodEntry, scene_id: 'scn_02' };
  const track = await loadVoiceTrack(await jobWith(voiceJson(fits, outdated)), threeScenes);
  assert.ok(track.status === 'refused');
  assert.deepStrictEqual(track.issues.map((issue) => [issue.code, issue.sceneId]), [['narration_changed', 'scn_02'], ['narration_without_audio', 'scn_03']]);
  assert.deepStrictEqual([...track.clips], [['scn_01', { path: 'voice/scn_01.wav', sha256: goodEntry.sha256, durationMs: 500 }]]);
  assert.equal(track.timingNotes.length, 1);
  assert.match(track.timingNotes[0] ?? '', /scn_01/);

  const unreadable = await loadVoiceTrack(await jobWith('{'), threeScenes);
  assert.ok(unreadable.status === 'refused');
  assert.deepStrictEqual([unreadable.clips.size, unreadable.timingNotes], [0, []]);
});

test('a path that is not inside the job folder is refused', async () => {
  for (const file of ['../clip.wav', '/etc/passwd', 'voice/../../clip.wav', 'C:\\clip.wav', '', 'voice//a.wav', 'a\u0000.wav']) {
    assert.equal(await codeFor({ file }), 'clip_unsafe_path', JSON.stringify(file));
  }
});

test('a symlink out of the job folder is refused, and one inside it is not', async () => {
  const jobFolder = await jobWith(voiceJson({ ...goodEntry, file: 'voice/link.wav' }));
  const outside = join(scratch, 'outside.wav');
  await writeFile(outside, clipBytes);
  await symlink(outside, join(jobFolder, 'voice/link.wav'));
  assert.equal((await onlyIssue(jobFolder)).code, 'clip_outside_job_folder');
  await rm(join(jobFolder, 'voice/link.wav'));
  await symlink('scn_01.wav', join(jobFolder, 'voice/link.wav'));
  assert.equal((await loadVoiceTrack(jobFolder, plan)).status, 'ready');
});

test('a sibling folder whose name starts like the job folder is outside it', async () => {
  const jobFolder = await jobWith(voiceJson({ ...goodEntry, file: 'voice/link.wav' }));
  const sibling = `${jobFolder}-evil`;
  await mkdir(sibling);
  await writeFile(join(sibling, 'clip.wav'), clipBytes);
  await symlink(join(sibling, 'clip.wav'), join(jobFolder, 'voice/link.wav'));
  assert.equal((await onlyIssue(jobFolder)).code, 'clip_outside_job_folder');
});

test('a file that is not audio by name, or is too big, is refused unread', async () => {
  assert.equal(await codeFor({ file: 'voice.json' }), 'clip_unsupported');
  const jobFolder = await jobWith(voiceJson(goodEntry));
  // A sparse file: large in length, not on disk.
  await truncate(join(jobFolder, 'voice/scn_01.wav'), MAX_CLIP_BYTES + 1);
  assert.equal((await onlyIssue(jobFolder)).code, 'clip_too_big');
});

test('an unusable length is refused', async () => {
  assert.equal(await codeFor({ duration_ms: 120_001 }), 'audio_too_long');
  assert.equal(await codeFor({ duration_ms: 9e15 }), 'audio_too_long');
  for (const durationMs of [0, -5, 1.5, 1e300, null, '500']) {
    assert.equal(await codeFor({ duration_ms: durationMs }), 'voice_file_invalid', String(durationMs));
  }
  for (const literal of ['NaN', 'Infinity', '1e999']) {
    const text = voiceJson(goodEntry).replace('"duration_ms":500', `"duration_ms":${literal}`);
    assert.equal((await onlyIssue(await jobWith(text))).code, 'voice_file_invalid', literal);
  }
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
