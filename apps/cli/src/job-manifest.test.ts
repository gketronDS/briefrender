// The manifest of a job folder, read as `render` and the script editor's player both read it.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFile, cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { runTestFfmpeg } from '../../media-executor/src/testing/audio.ts';
import { writeNumberedCamera } from '../../media-executor/src/testing/camera-file.ts';
import { MARKER_PICTURE_16X9, writeMarkerJob } from '../../media-executor/src/testing/marker-job.ts';
import { assertFfmpegInstalled } from '../../media-executor/src/testing/markers.ts';
import { runCli } from './cli.ts';
import { runRenderCommand } from './render-command.ts';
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

// A job with silent audio for two scenes, and a camera file for each. The second file was
// recorded with other sound than the scene has now.
async function jobWithFaces(name: string): Promise<string> {
  const folder = await copyOf(name);
  assert.equal(await runCli(['voice', folder, '--driver', 'silence'], silentIo), 0);
  const voice = JSON.parse(await readFile(join(folder, 'voice.json'), 'utf8')) as { scenes: { scene_id: string; sha256: string }[] };
  const scenes = [];
  for (const entry of voice.scenes) {
    const audioSha256 = entry.scene_id === 'scn_01' ? entry.sha256 : 'a'.repeat(64);
    const file = `voice/takes/${entry.scene_id}/take-1.mp4`;
    const face = await writeNumberedCamera(folder, file, { widthPx: 320, heightPx: 180, pictureCount: 5, audioSha256 });
    scenes.push({ scene_id: entry.scene_id, file, sha256: face.sha256, duration_ms: face.durationMs, width_px: 320, height_px: 180, audio_sha256: audioSha256 });
  }
  await writeFile(join(folder, 'presenter.json'), JSON.stringify({ format: 'briefrender-presenter/1', corner: 'bottom_left', size: 'small', scenes }));
  return folder;
}

function collectingIo() {
  const printed = { out: '', error: '' };
  const io = {
    stdout: { write: (text: string) => ((printed.out += text), true) },
    stderr: { write: (text: string) => ((printed.error += text), true) },
  };
  return { io, printed };
}

const FACELESS_NOTE = 'Note: scene "scn_02": it is shown without the speaker\'s face, because the video does not use the sound recorded with the camera.\n';

test('render shows the face recorded with the scene audio, and names the scene that keeps none', async () => {
  const folder = await jobWithFaces('faces');
  const { manifest, facelessSceneIds } = await readReady(folder);
  assert.deepEqual(manifest.scenes.map((scene) => scene.presenter?.path), ['voice/takes/scn_01/take-1.mp4', undefined, undefined]);
  assert.deepEqual(facelessSceneIds, ['scn_02']);

  const { io, printed } = collectingIo();
  assert.equal(await runCli(['render', folder, '--size', '720p'], io), 0, printed.error);
  assert.match(printed.out, /^Voice: 2 scenes have audio\nPresenter: 1 scene shows the speaker's face$/m);
  assert.equal(printed.error, FACELESS_NOTE);
  assert.equal(await readFile(join(folder, 'manifest.json'), 'utf8'), manifestText(manifest));
  const report = JSON.parse(await readFile(join(folder, 'render-report.json'), 'utf8'));
  assert.deepEqual(report.presenter, { shown_scenes: ['scn_01'], left_out_scenes: ['scn_02'] });
});

test('without the voice no face is shown, and without presenter.json nothing changes', async () => {
  const folder = await jobWithFaces('no-faces');
  const silent = await readJobManifest(folder, { ...RENDER_DEFAULTS, noVoice: true });
  assert.ok(silent.status === 'ready');
  assert.deepEqual(silent.facelessSceneIds, ['scn_01', 'scn_02']);
  await rm(join(folder, 'presenter.json'));
  const silentBefore = await readJobManifest(folder, { ...RENDER_DEFAULTS, noVoice: true });
  assert.ok(silentBefore.status === 'ready');
  assert.equal(manifestText(silent.manifest), manifestText(silentBefore.manifest));
  const spoken = await readReady(folder);
  assert.deepEqual(spoken.facelessSceneIds, []);
  assert.doesNotMatch(manifestText(spoken.manifest), /presenter/);
});

test('a face for a scene that the plan no longer has is left out with a note, with and without the voice', async () => {
  const folder = await jobWithFaces('gone-scene');
  const plan = JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8'));
  plan.scenes.splice(1, 1);
  await writeFile(join(folder, 'plan.json'), JSON.stringify(plan));
  // Takes the audio of that scene out of voice.json and keeps the rest; presenter.json stays as it is.
  assert.equal(await runCli(['voice', folder, '--driver', 'silence'], silentIo), 0);
  const goneNote = 'Note: scene "scn_02" is no longer in the plan, so its face is left out.\n';

  const spoken = collectingIo();
  assert.equal(await runCli(['render', folder, '--size', '720p'], spoken.io), 0, spoken.printed.error);
  assert.equal(spoken.printed.error, goneNote);
  const report = JSON.parse(await readFile(join(folder, 'render-report.json'), 'utf8'));
  assert.deepEqual(report.presenter, { shown_scenes: ['scn_01'], left_out_scenes: [] });

  const silent = collectingIo();
  assert.equal(await runCli(['render', folder, '--size', '720p', '--no-voice'], silent.io), 0, silent.printed.error);
  assert.equal(silent.printed.error, FACELESS_NOTE.replace('scn_02', 'scn_01') + goneNote);
});

test('a camera file that changed stops the render before anything is written', async () => {
  const folder = await jobWithFaces('changed-face');
  await appendFile(join(folder, 'voice/takes/scn_02/take-1.mp4'), 'x');
  const { io, printed } = collectingIo();
  assert.equal(await runCli(['render', folder], io), 1);
  assert.match(printed.error, /^Cannot render: 1 problem\(s\) found\. Nothing was written\.\n  Scene "scn_02": its camera video .* is not the one presenter\.json records; .*\n$/);
  await assert.rejects(readFile(join(folder, 'manifest.json')), /ENOENT/);
});

// Every file directly in the folder, by name, with its bytes.
async function filesIn(folder: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.isFile()) {
      files.set(entry.name, await readFile(join(folder, entry.name), 'base64'));
    }
  }
  return files;
}

test('a camera file with the wrong content is refused before the earlier video is removed', async () => {
  const folder = await jobWithFaces('wrong-content');
  assert.equal(await runCli(['render', folder, '--size', '720p'], silentIo), 0);

  // Its sha256 is right, so only a look into the file can tell.
  const file = 'voice/takes/scn_01/take-1.mp4';
  const camera = join(folder, file);
  await runTestFfmpeg(['-y', '-f', 'lavfi', '-i', 'color=gray:s=320x180:r=25:d=0.2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', `file:${camera}`]);
  const presenterFile = JSON.parse(await readFile(join(folder, 'presenter.json'), 'utf8'));
  presenterFile.scenes[0].sha256 = createHash('sha256').update(await readFile(camera)).digest('hex');
  await writeFile(join(folder, 'presenter.json'), JSON.stringify(presenterFile));
  const before = await filesIn(folder);
  assert.ok(before.has('video.mp4') && before.has('render-report.json'));

  const named = `The camera video "${file}" for scene "scn_01"`;
  const wrong = collectingIo();
  assert.equal(await runCli(['render', folder, '--size', '720p'], wrong.io), 1);
  assert.equal(
    wrong.printed.error,
    `Cannot render: 1 problem(s) found. Nothing was written.\n  ${named} is not H.264 video in yuv420p at a constant 30 pictures a second; record the scene again.\n`,
  );
  assert.deepEqual(await filesIn(folder), before);

  // Without ffprobe the file cannot be judged, so it is not blamed.
  const unchecked = collectingIo();
  assert.equal(await runRenderCommand([folder, '--size', '720p'], unchecked.io, { tools: { ffprobe: join(scratch, 'no-such-ffprobe') } }), 1);
  assert.match(unchecked.printed.error, /^Cannot render: 1 problem\(s\) found\. Nothing was written\.\n  ffprobe was not found; .*\n$/);
  assert.deepEqual(await filesIn(folder), before);

  // The editor's player reads the manifest for every view, and does not look into the files.
  await readReady(folder);
});

test('without the voice a camera file is not needed, so a missing one does not stop the render', async () => {
  const folder = await jobWithFaces('lost-face');
  await rm(join(folder, 'voice/takes/scn_01/take-1.mp4'));
  const spoken = await readJobManifest(folder, RENDER_DEFAULTS);
  assert.ok(spoken.status === 'refused');
  assert.match(spoken.problems.join(), /^Scene "scn_01": its camera video .* is missing/);
  const silent = await readJobManifest(folder, { ...RENDER_DEFAULTS, noVoice: true });
  assert.ok(silent.status === 'ready', JSON.stringify(silent));
  assert.deepEqual(silent.facelessSceneIds, ['scn_01', 'scn_02']);
});
