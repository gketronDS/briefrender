// The manifest of a job folder, read as `render` and the script editor's player both read it.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFile, cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { MARKER_PICTURE_16X9, writeMarkerJob } from '../../media-executor/src/testing/marker-job.ts';
import { assertFfmpegInstalled } from '../../media-executor/src/testing/markers.ts';
import { runCli } from './cli.ts';
import { manifestSha256, manifestText, readJobManifest, RENDER_DEFAULTS } from './job-manifest.ts';

await assertFfmpegInstalled();

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-job-manifest-'));
after(() => rm(scratch, { recursive: true, force: true }));
const markerJob = join(scratch, 'marker');
await writeMarkerJob(markerJob);
const silentIo = { stdout: { write: () => true }, stderr: { write: () => true } };

async function copyOf(name: string): Promise<string> {
  const folder = join(scratch, name);
  await cp(markerJob, folder, { recursive: true });
  return folder;
}

async function readReady(folder: string) {
  const read = await readJobManifest(folder, RENDER_DEFAULTS);
  assert.ok(read.status === 'ready', JSON.stringify(read));
  return read;
}

test('the text and the digest are those that render writes', async () => {
  const folder = await copyOf('rendered');
  assert.equal(await runCli(['voice', folder, '--driver', 'silence'], silentIo), 0);
  const { manifest, voice } = await readReady(folder);
  assert.equal(voice.sceneCount, 2);
  assert.deepEqual(voice.problems, []);
  assert.equal(await runCli(['render', folder, '--size', '720p'], silentIo), 0);
  assert.equal(await readFile(join(folder, 'manifest.json'), 'utf8'), manifestText(manifest));
  const report = JSON.parse(await readFile(join(folder, 'render-report.json'), 'utf8'));
  assert.equal(manifestSha256(manifest), report.manifest_sha256);
  assert.equal(manifestSha256(manifest), createHash('sha256').update(await readFile(join(folder, 'manifest.json'))).digest('hex'));
});

test('a voice that no longer fits is told apart from every other problem', async () => {
  const folder = await copyOf('old-voice');
  assert.equal(await runCli(['voice', folder, '--driver', 'silence'], silentIo), 0);
  const plan = JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8'));
  plan.scenes[0].narration.text = 'Other words.';
  await writeFile(join(folder, 'plan.json'), JSON.stringify(plan));
  const refused = await readJobManifest(folder, RENDER_DEFAULTS);
  assert.ok(refused.status === 'voice_refused');
  assert.match(refused.problems.join(), /^Scene "scn_01": its narration has changed since its audio was made/);
  const partly = await readJobManifest(folder, { ...RENDER_DEFAULTS, useVoiceThatFits: true });
  assert.ok(partly.status === 'ready');
  assert.deepEqual(partly.voice.problems, refused.problems);
  // The last scene has no words.
  assert.deepEqual(partly.manifest.scenes.map((scene) => scene.audio !== undefined), [false, true, false]);
  const silent = await readJobManifest(folder, { ...RENDER_DEFAULTS, noVoice: true });
  assert.ok(silent.status === 'ready');
  assert.equal(silent.voice.sceneCount, null);
  assert.equal(silent.manifest.audio_track, undefined);
});

test('a file that is no plan and a changed picture are refused, each in its own way', async () => {
  const folder = await copyOf('broken');
  await appendFile(join(folder, MARKER_PICTURE_16X9), 'x');
  const changed = await readJobManifest(folder, RENDER_DEFAULTS);
  assert.ok(changed.status === 'refused');
  assert.equal(changed.problems.length, 1);
  await writeFile(join(folder, 'plan.json'), '{');
  const unreadable = await readJobManifest(folder, RENDER_DEFAULTS);
  assert.deepEqual(unreadable, { status: 'unreadable', problem: `Cannot read plan: ${join(folder, 'plan.json')} is not a video plan (not valid JSON)` });
});
