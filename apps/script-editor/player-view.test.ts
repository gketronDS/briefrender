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
import { MARKER_PICTURE_16X9, writeMarkerJob } from '../media-executor/src/testing/marker-job.ts';
import type { PlayerReply, PlayerVideo } from './script-types.ts';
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
assert.equal(await runCli(['plan', briefJob, '--stand-in', '--no-tracking'], silentIo), 0);
for (const job of [markerJob, briefJob]) {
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

test('the digest is that of the manifest.json that render writes', async (t) => {
  for (const job of [markerJob, briefJob]) {
    const folder = await copyOf(job, `${job === markerJob ? 'marker' : 'brief'}-rendered`);
    const video = await videoOf(await openEditor(t, folder));
    // The size of the video is not part of its manifest.
    assert.equal(await runCli(['render', folder, '--size', '720p'], silentIo), 0);
    const written = await readFile(join(folder, 'manifest.json'));
    assert.equal(video.digest, createHash('sha256').update(written).digest('hex'));
    assert.deepEqual(video.manifest, JSON.parse(written.toString('utf8')));
    assert.equal(video.silentBecause, null);
  }
});

test('every picture, clip and font of the video has an address that is answered', async (t) => {
  for (const job of [markerJob, briefJob]) {
    const editor = await openEditor(t, job);
    const { manifest, pictures, clips, fonts } = await videoOf(editor);
    const has = (list: { file: string }[], file: string) => assert.ok(list.some((one) => one.file === file), file);
    has(fonts, manifest.font.file_name);
    for (const scene of manifest.scenes) {
      if (scene.picture !== undefined) has(pictures, scene.picture.path);
      if (scene.audio !== undefined) has(clips, scene.audio.path);
      scene.drawing?.texts.forEach((text) => has(fonts, text.font_file));
    }
    for (const { url } of [...pictures, ...clips, ...fonts]) {
      assert.equal((await editor.send('GET', url)).status, 200, url);
    }
  }
});

test('a voice that is out of date gives a video without sound, and the reason', async (t) => {
  const folder = await copyOf(markerJob, 'out-of-date');
  await changeJson(join(folder, 'plan.json'), (plan) => (plan.scenes[1].narration.text = 'Other words.'));
  const video = await videoOf(await openEditor(t, folder));
  assert.equal(video.manifest.audio_track, undefined);
  assert.deepEqual(video.clips, []);
  assert.deepEqual(video.silentBecause, ['Scene 2: its narration has changed since its audio was made; use “Remake voice” below.']);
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
  const { silentBecause } = await videoOf(await openEditor(t, folder));
  assert.ok(silentBecause !== null && silentBecause.length > 0);
  assert.equal(findUnsafeCharacter(silentBecause.join('')), null);
});
