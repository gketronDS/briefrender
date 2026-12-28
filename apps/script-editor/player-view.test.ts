// /api/player: what the page needs to play the video that `render` would make.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { UNSAFE_TEXT, findUnsafeCharacter } from '../../packages/contracts/src/testing/unsafe-characters.ts';
import { runCli } from '../cli/src/cli.ts';
import { writeNumberedCamera } from '../media-executor/src/testing/camera-file.ts';
import { MARKER_PICTURE_16X9, writeMarkerJob } from '../media-executor/src/testing/marker-job.ts';
import type { PlayerReply, PlayerVideo, ViewReply } from './script-types.ts';
import { startTimes } from './page/scene-times.ts';
import { openEditor } from './testing/editor-client.ts';
import type { EditorClient } from './testing/editor-client.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-player-view-'));
after(() => rm(scratch, { recursive: true, force: true }));
const silentIo = { stdout: { write: () => true }, stderr: { write: () => true } };
const SAMPLES = fileURLToPath(new URL('../media-executor/src/brief-deck/samples/', import.meta.url));

// A picture deck and a brief, both with silent audio.
const markerJob = join(scratch, 'marker');
await writeMarkerJob(markerJob);
const briefJob = join(scratch, 'brief');
assert.equal(await runCli(['brief', join(SAMPLES, 'every-slide-kind.brief.json'), '--out', briefJob], silentIo), 0);
assert.equal(await runCli(['plan', briefJob, '--stand-in'], silentIo), 0);
// A brief whose slide has a picture beside code.
const pictureJob = join(scratch, 'picture');
assert.equal(await runCli(['brief', join(SAMPLES, 'code-beside-picture.brief.json'), '--out', pictureJob], silentIo), 0);
assert.equal(await runCli(['plan', pictureJob, '--stand-in'], silentIo), 0);
for (const job of [markerJob, briefJob, pictureJob]) {
  assert.equal(await runCli(['voice', job, '--driver', 'silence'], silentIo), 0);
}

async function copyOf(job: string, name: string): Promise<string> {
  const folder = join(scratch, name);
  await cp(job, folder, { recursive: true });
  return folder;
}

async function changeJson(path: string, change: (value: any) => void): Promise<void> {
  const value = JSON.parse(await readFile(path, 'utf8'));
  change(value);
  await writeFile(path, JSON.stringify(value));
}

async function askPlayer(editor: EditorClient): Promise<PlayerReply> {
  return JSON.parse(Buffer.from((await editor.send('GET', '/api/player')).text, 'latin1').toString('utf8')) as PlayerReply;
}

async function videoOf(editor: EditorClient): Promise<PlayerVideo> {
  const reply = await askPlayer(editor);
  assert.ok(reply.ok, JSON.stringify(reply));
  return reply.video;
}

test('the start times on the cards are those of the video', async (t) => {
  // With the lengths of the audio, and with the planned ones.
  const withoutAudio = await copyOf(briefJob, 'brief-without-audio');
  await rm(join(withoutAudio, 'voice.json'));
  for (const folder of [markerJob, briefJob, withoutAudio]) {
    const editor = await openEditor(t, folder);
    const { manifest } = await videoOf(editor);
    const startFrames = startTimes((await editor.view()).scenes).map((seconds) => Math.round(seconds * manifest.fps));
    assert.deepEqual(startFrames, manifest.scenes.map((scene) => scene.first_frame));
  }
});

test('the digest is that of the manifest.json that render writes', async (t) => {
  for (const job of [markerJob, briefJob]) {
    const folder = await copyOf(job, `${job === markerJob ? 'marker' : 'brief'}-rendered`);
    const video = await videoOf(await openEditor(t, folder));
    // The size of the video is not part of its manifest.
    assert.equal(await runCli(['render', folder, '--size', '720p'], silentIo), 0);
    const written = await readFile(join(folder, 'manifest.json'));
    assert.equal(video.digest, createHash('sha256').update(written).digest('hex'));
    assert.deepEqual(video.manifest, JSON.parse(written.toString('utf8')));
    assert.deepEqual(video.voiceProblems, []);
  }
});

test('every picture, clip and font of the video has an address that is answered', async (t) => {
  for (const job of [markerJob, briefJob, pictureJob]) {
    const editor = await openEditor(t, job);
    const { manifest, pictures, clips, fonts } = await videoOf(editor);
    const has = (list: { file: string }[], file: string) => assert.ok(list.some((one) => one.file === file), file);
    has(fonts, manifest.font.file_name);
    for (const scene of manifest.scenes) {
      if (scene.picture !== undefined) has(pictures, scene.picture.path);
      scene.drawing?.pictures?.forEach(({ picture }) => has(pictures, picture.path));
      if (scene.audio !== undefined) has(clips, scene.audio.path);
      scene.drawing?.texts.forEach((text) => has(fonts, text.font_file));
    }
    for (const { url } of [...pictures, ...clips, ...fonts]) {
      assert.equal((await editor.send('GET', url)).status, 200, url);
    }
  }
});

// The number of each scene that has sound.
function scenesWithSound({ manifest }: PlayerVideo): number[] {
  return manifest.scenes.flatMap((scene, index) => (scene.audio === undefined ? [] : [index + 1]));
}

test('scenes whose audio is missing or out of date are silent with planned lengths, the others play', async (t) => {
  const folder = await copyOf(briefJob, 'partly-voiced');
  const editor = await openEditor(t, folder);
  // So that a planned length can be told from the length of the audio.
  await changeJson(join(folder, 'voice.json'), (voice) => voice.scenes.forEach((entry: { duration_ms: number }) => (entry.duration_ms += 1000)));
  const whole = await videoOf(editor);
  await changeJson(join(folder, 'voice.json'), (voice) => voice.scenes.splice(1, 1));
  await changeJson(join(folder, 'plan.json'), (plan) => (plan.scenes[2].narration.text = 'Other words.'));
  const video = await videoOf(editor);
  // Scene 7 has no words.
  assert.deepEqual(scenesWithSound(whole), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(scenesWithSound(video), [1, 4, 5, 6]);
  assert.deepEqual(video.clips, whole.clips.filter((_, index) => index !== 1 && index !== 2));
  assert.deepEqual(video.voiceProblems, [
    'Scene 3: its narration has changed since its audio was made; use “Remake voice” under “Narration”.',
    'Scene 2: it has narration but no audio; use “Remake voice” under “Narration”.',
  ]);
  // A scene lasts a little longer than its audio, here by 6 frames; rounding can add one.
  const shorterBy = whole.manifest.scenes.map((scene, index) => scene.frame_count - (video.manifest.scenes[index]?.frame_count ?? 0));
  assert.deepEqual(shorterBy, [0, 36, 37, 0, 0, 0, 0]);
});

// Both scenes with sound get a camera file; only that of scene 1 was recorded with the scene's audio.
async function addFaces(folder: string): Promise<void> {
  const voice = JSON.parse(await readFile(join(folder, 'voice.json'), 'utf8'));
  const scenes = [];
  for (const [index, entry] of voice.scenes.entries()) {
    const audioSha256 = index === 0 ? entry.sha256 : '0'.repeat(64);
    const face = await writeNumberedCamera(folder, `voice/takes/${entry.scene_id}.mp4`, { widthPx: 320, heightPx: 180, pictureCount: 5, audioSha256 });
    scenes.push({ scene_id: entry.scene_id, file: face.path, sha256: face.sha256, duration_ms: face.durationMs, width_px: 320, height_px: 180, audio_sha256: audioSha256 });
  }
  await writeFile(join(folder, 'presenter.json'), JSON.stringify({ format: 'briefrender-presenter/1', corner: 'top_left', size: 'small', scenes }));
}

test('the camera file of a shown face has an address, and a scene left without its face is named', async (t) => {
  const folder = await copyOf(markerJob, 'faces');
  const editor = await openEditor(t, folder);
  assert.deepEqual((await videoOf(editor)).presenters, []);
  await addFaces(folder);
  const video = await videoOf(editor);
  assert.deepEqual(video.presenters.map((face) => face.file), ['voice/takes/scn_01.mp4']);
  assert.deepEqual(video.facelessNotes, ["Note: scene 2: it is shown without the speaker's face, because the video does not use the sound recorded with the camera."]);

  const url = video.presenters[0]?.url ?? '';
  const whole = await editor.send('GET', url);
  assert.deepEqual([whole.status, whole.headers['content-type']], [200, 'video/mp4']);
  const part = await editor.send('GET', url, { range: 'bytes=4-7' });
  assert.deepEqual([part.status, part.text], [206, 'ftyp']);
});

test('a face left over from a scene that is gone does not take the video away', async (t) => {
  const folder = await copyOf(markerJob, 'gone-scene');
  await addFaces(folder);
  await changeJson(join(folder, 'presenter.json'), (presenter) => (presenter.scenes[1].scene_id = 'scn_09'));
  const video = await videoOf(await openEditor(t, folder));
  assert.deepEqual(video.presenters.map((face) => face.file), ['voice/takes/scn_01.mp4']);
  assert.deepEqual(video.facelessNotes, ['Note: scene "scn_09" is no longer in the plan, so its face is left out.']);
});

test('a voice.json that cannot be read makes every scene silent, and the reason is given', async (t) => {
  const folder = await copyOf(markerJob, 'no-voice-file');
  await writeFile(join(folder, 'voice.json'), '{');
  const video = await videoOf(await openEditor(t, folder));
  assert.equal(video.manifest.audio_track, undefined);
  assert.deepEqual(video.clips, []);
  assert.deepEqual(video.voiceProblems, ['voice.json is not a voice file (not valid JSON); use “Remake voice” under “Narration”.']);
});

test('a video that render would refuse is refused with the same sentence', async (t) => {
  const folder = await copyOf(markerJob, 'changed-picture');
  const editor = await openEditor(t, folder);
  await writeFile(join(folder, MARKER_PICTURE_16X9), 'not a picture');
  let printed = '';
  const io = { ...silentIo, stderr: { write: (text: string) => (printed += text) } };
  assert.equal(await runCli(['render', folder], io), 1);
  const reply = await askPlayer(editor);
  assert.ok(!reply.ok);
  assert.equal(reply.reason, 'refused');
  assert.deepEqual(printed.split('\n').slice(1, -1).map((line) => line.trim().replace('Scene "scn_01"', 'Scene 1')), reply.messages);
});

test('hostile text reaches the sentences only as escapes', async (t) => {
  const folder = await copyOf(markerJob, 'hostile');
  await changeJson(join(folder, 'plan.json'), (plan) => (plan.scenes[0].id = UNSAFE_TEXT));
  const { voiceProblems } = await videoOf(await openEditor(t, folder));
  assert.ok(voiceProblems.length > 0);
  assert.equal(findUnsafeCharacter(voiceProblems.join('')), null);
});

test('the still slide on the script page has the picture where the video has it', async (t) => {
  const editor = await openEditor(t, pictureJob);
  const { manifest } = await videoOf(editor);
  const reply = JSON.parse((await editor.send('GET', '/api/script')).text) as ViewReply;
  assert.ok(reply.ok);
  const slide = reply.view.scenes[1]?.slide;
  assert.ok(slide?.kind === 'drawing');
  const { x, w } = manifest.scenes[1]!.drawing!.pictures![0]!.rect;
  const [picture] = slide.drawing.pictures;
  assert.equal(slide.drawing.pictures.length, 1);
  assert.equal(picture?.x, Math.round(x * 1920));
  assert.ok(Math.abs((picture?.width ?? 0) - w * 1920) <= 1);
  assert.equal((await editor.send('GET', picture?.url ?? '')).status, 200);
});
