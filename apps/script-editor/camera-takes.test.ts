// Camera takes on the page: one upload gives sound and picture, using it shows the face, and what
// `render` then makes has both in step.
import assert from 'node:assert/strict';
import nodeFs from 'node:fs';
import nodeFiles, { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { TestContext } from 'node:test';
import { runRenderCommand } from '../cli/src/render-command.ts';
import { loudnessByFrame, runTestFfmpeg } from '../media-executor/src/testing/audio.ts';
import { brightnessByPicture, changesOf, writeCameraRecording } from '../media-executor/src/testing/camera-recording.ts';
import { writeFakeFfmpeg } from '../media-executor/src/testing/fake-ffmpeg.ts';
import { writeMarkerJob } from '../media-executor/src/testing/marker-job.ts';
import type { SceneView, ScriptView } from './script-types.ts';
import { openEditor, saveBody } from './testing/editor-client.ts';
import type { Answer, EditorClient } from './testing/editor-client.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-camera-takes-'));
after(() => rm(scratch, { recursive: true, force: true }));
const markerJob = join(scratch, 'marker');
await writeMarkerJob(markerJob);
const cameraPath = join(scratch, 'camera.webm');
await writeCameraRecording(cameraPath);
const camera = await readFile(cameraPath);
const CAMERA_TYPE = { 'content-type': 'video/webm;codecs=vp8,opus' };

let copyCount = 0;
async function freshJob(): Promise<string> {
  copyCount += 1;
  const folder = join(scratch, `copy-${copyCount}`);
  await cp(markerJob, folder, { recursive: true });
  return folder;
}

async function variant(name: string, options: string[]): Promise<Buffer> {
  const path = join(scratch, name);
  await runTestFfmpeg(['-i', `file:${cameraPath}`, '-c', 'copy', ...options, `file:${path}`]);
  return readFile(path);
}
const soundOnly = await variant('sound.webm', ['-vn']);

const replyOf = (answer: Answer): any => JSON.parse(Buffer.from(answer.text, 'latin1').toString('utf8'));

async function makeSilence(editor: EditorClient): Promise<void> {
  await change(editor, '/api/voice/free', { driver: 'silence' });
  while (replyOf(await editor.send('GET', '/api/voice/run')).state !== 'finished') {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function change(editor: EditorClient, path: string, body: object): Promise<Answer> {
  return editor.change(path, { base_fingerprint: (await editor.view()).fingerprint, ...body });
}

const use = (editor: EditorClient, take: number, more: object = {}): Promise<Answer> => change(editor, '/api/take/use', { scene_id: 'scn_01', take, accept_other_words: false, ...more });
const firstScene = (answer: Answer): SceneView => replyOf(answer).view.scenes[0];
const facesOf = (view: ScriptView): string[] => view.scenes.map((scene) => scene.face);

test('one upload of a camera becomes a take with a picture that the page can play', async (t) => {
  const folder = await freshJob();
  const uploadsFolder = join(scratch, 'uploads');
  await mkdir(uploadsFolder);
  const editor = await openEditor(t, folder, { uploadsFolder });
  const mp4 = await variant('camera.mp4', ['-c:v', 'libx264', '-c:a', 'aac', '-movflags', 'frag_keyframe+empty_moov']);
  for (const [index, [type, body]] of ([['video/webm;codecs=vp8,opus', camera], ['Video/MP4', mp4]] as const).entries()) {
    const saved = await editor.record('scn_01', body, { 'content-type': type });
    assert.equal(saved.status, 200, saved.text);
    assert.deepEqual([replyOf(saved).take, replyOf(saved).notes], [index + 1, []]);
    const [take] = firstScene(saved).takes;
    assert.deepEqual([take?.video?.width, take?.video?.height, take?.inUse], [320, 240, false]);
    assert.ok(Math.abs((take?.seconds ?? 0) - 4) < 0.1);
    const played = await editor.send('GET', take?.video?.url ?? '', { range: 'bytes=0-99' });
    assert.deepEqual([played.status, played.headers['content-type'], played.text.slice(4, 8)], [206, 'video/mp4', 'ftyp']);
  }
  assert.deepEqual(await readdir(uploadsFolder), []);
  assert.ok(!(await readdir(folder)).includes('presenter.json'));

  // Without its picture the take is still there to use.
  await rm(join(folder, 'voice/takes/scn_01/take-2.mp4'));
  assert.deepEqual((await editor.view()).scenes[0]?.takes.map((take) => take.video === null), [true, false]);
});

test('a camera upload without a usable picture is kept as sound, and one without sound is refused', async (t) => {
  const folder = await freshJob();
  const editor = await openEditor(t, folder);
  const saved = await editor.record('scn_01', soundOnly, CAMERA_TYPE);
  assert.equal(saved.status, 200, saved.text);
  assert.match(replyOf(saved).notes.join(), /^No picture in the recording could be used, so only its sound was saved/);
  assert.equal(firstScene(saved).takes[0]?.video, null);

  const silentFilm = await editor.record('scn_01', await variant('picture.webm', ['-an']), CAMERA_TYPE);
  assert.equal(silentFilm.status, 422);
  assert.match(silentFilm.text, /could not be read as sound, so nothing was saved/);
  // The type says what the page wanted to keep: with an audio type the picture is not looked at.
  assert.equal(firstScene(await editor.record('scn_01', camera)).takes[0]?.video, null);
  assert.equal((await readdir(join(folder, 'voice/takes/scn_01'))).length, 2);
});

test('a picture that stops long before the sound is kept, with a note', async (t) => {
  const editor = await openEditor(t, await freshJob());
  const whole = await editor.record('scn_01', camera, CAMERA_TYPE);
  assert.deepEqual(replyOf(whole).notes, []);
  const shortPicture = join(scratch, 'short-picture.webm');
  await runTestFfmpeg(['-t', '1', '-i', `file:${cameraPath}`, '-i', `file:${cameraPath}`, '-map', '0:v', '-map', '1:a', '-c', 'copy', `file:${shortPicture}`]);
  const saved = await editor.record('scn_01', await readFile(shortPicture), CAMERA_TYPE);
  assert.deepEqual(replyOf(saved).notes, ['For about 3 seconds the camera gave no picture, so your face stands still there. Look at the take to its end.']);
  assert.notEqual(firstScene(saved).takes[1]?.video, null);
});

test('when only the picture fails for a reason of this computer, nothing is saved and the person is told', async (t) => {
  const folder = await freshJob();
  const ffmpeg = await writeFakeFfmpeg('case "$last" in *.mp4) echo "No space left on device" >&2; exit 228 ;; esac\nexec "$REAL" "$@"');
  const editor = await openEditor(t, folder, { tools: { ffmpeg } });
  const refused = await editor.record('scn_01', camera, CAMERA_TYPE);
  assert.equal(refused.status, 422);
  assert.match(refused.text, /^.*The disk is full, so nothing was saved/);
  assert.ok(!(await readdir(folder)).includes('takes.json'));
});

test('using a camera take shows the face, and other sound hides it', async (t) => {
  const folder = await freshJob();
  const editor = await openEditor(t, folder);
  await editor.record('scn_01', camera, CAMERA_TYPE);
  await editor.record('scn_01', soundOnly, CAMERA_TYPE);
  assert.deepEqual(facesOf(await editor.view()), ['none', 'none', 'none']);
  assert.equal(firstScene(await use(editor, 1)).face, 'shown');

  // Silence takes the place of the sound; the face stays chosen, and comes back with its take.
  await makeSilence(editor);
  assert.deepEqual(facesOf(await editor.view()), ['other_audio', 'none', 'none']);
  assert.equal(firstScene(await use(editor, 1)).face, 'shown');

  assert.equal(firstScene(await use(editor, 1, { show_face: false })).face, 'none');
  assert.equal(firstScene(await use(editor, 1, { show_face: true })).face, 'shown');
  assert.equal(firstScene(await use(editor, 2)).face, 'none');
  await use(editor, 1);
  assert.equal(firstScene(await change(editor, '/api/take/clear', { scene_id: 'scn_01' })).face, 'none');
  assert.ok(!(await readdir(folder)).includes('presenter.json'));
  assert.equal((await use(editor, 1, { show_face: 'yes' })).status, 422);
});

test('the look of the faces is set for the whole video', async (t) => {
  const folder = await freshJob();
  const editor = await openEditor(t, folder);
  assert.deepEqual((await editor.view()).presenter, { corner: 'bottom_right', size: 'medium', problem: null });
  const set = await change(editor, '/api/presenter', { corner: 'top_left', size: 'large' });
  assert.equal(set.status, 200, set.text);
  assert.deepEqual(replyOf(set).view.presenter, { corner: 'top_left', size: 'large', problem: null });
  for (const bad of [{ corner: 'middle', size: 'large' }, { corner: 'top_left' }, { corner: 'top_left', size: 'large', file: '/' }]) {
    assert.equal((await change(editor, '/api/presenter', bad)).status, 422);
  }
  const conflict = await editor.change('/api/presenter', { base_fingerprint: 'another', corner: 'top_left', size: 'small' });
  assert.deepEqual([conflict.status, replyOf(conflict).reason], [409, 'conflict']);
  await writeFile(join(folder, 'voice.lock'), '1\n');
  assert.match((await change(editor, '/api/presenter', { corner: 'top_left', size: 'small' })).text, /Another voice command/);
  await rm(join(folder, 'voice.lock'));
  assert.deepEqual((await editor.view()).presenter.size, 'large');
});

test('a presenter.json that render would refuse is said on the page and never written over', async (t) => {
  const folder = await freshJob();
  const editor = await openEditor(t, folder);
  await editor.record('scn_01', camera, CAMERA_TYPE);
  await use(editor, 1);
  const good = await readFile(join(folder, 'presenter.json'), 'utf8');

  await writeFile(join(folder, 'presenter.json'), '{ mine');
  const view = await editor.view();
  assert.match(view.presenter.problem ?? '', /^presenter\.json cannot be used \(not valid JSON\)/);
  assert.deepEqual(facesOf(view), ['none', 'none', 'none']);
  const used = await use(editor, 1);
  assert.equal(firstScene(used).audio.state, 'recorded');
  assert.match(replyOf(used).notes.join(), /the face is not shown: presenter\.json cannot be used/);
  assert.equal((await change(editor, '/api/presenter', { corner: 'top_left', size: 'large' })).status, 422);
  assert.equal(await readFile(join(folder, 'presenter.json'), 'utf8'), '{ mine');

  await writeFile(join(folder, 'presenter.json'), good.replace('"scn_01"', '"scn_09"'));
  assert.equal((await editor.view()).presenter.problem, null, 'a face of a scene that is gone is no problem');
  await writeFile(join(folder, 'presenter.json'), good);
  await rm(join(folder, 'voice/takes/scn_01/take-1.mp4'));
  const without = await editor.view();
  assert.match(without.presenter.problem ?? '', /^Scene 1: its camera video .* is missing/);
  assert.equal(without.scenes[0]?.face, 'none');
});

// Until the returned function is called, this function of Node refuses every path with that ending.
// Rights on files cannot be used for it: root may do everything.
function refusePaths(t: TestContext, module: object, name: string, ending: string, pathIndex = 0): () => void {
  const functions = module as Record<string, (...values: any[]) => unknown>;
  const real = functions[name];
  assert.ok(real !== undefined);
  const mocked = t.mock.method(functions, name, (...values: any[]) => {
    if (String(values[pathIndex]).endsWith(ending)) {
      throw Object.assign(new Error('refused by the test'), { code: 'EACCES' });
    }
    return real(...values);
  });
  syncBuiltinESMExports();
  return () => {
    mocked.mock.restore();
    syncBuiltinESMExports();
  };
}

test('when only the face step cannot use a file, the change of the sound is shown, with a note', async (t) => {
  const folder = await freshJob();
  const editor = await openEditor(t, folder);
  await editor.record('scn_01', camera, CAMERA_TYPE);

  const allowReading = refusePaths(t, nodeFs, 'createReadStream', '.mp4');
  const unread = await use(editor, 1);
  allowReading();
  assert.equal(unread.status, 200, unread.text);
  assert.deepEqual([firstScene(unread).audio.state, firstScene(unread).face], ['recorded', 'none']);
  assert.match(replyOf(unread).notes.join(), /^The sound of take 1 is used, but the face is not shown: .*take-1\.mp4" cannot be read \(EACCES\)\.$/);

  // The new file gets its name last, so that is where a write is refused here.
  const allowWriting = refusePaths(t, nodeFiles, 'rename', 'presenter.json', 1);
  const unwritten = await use(editor, 1);
  allowWriting();
  assert.equal(unwritten.status, 200, unwritten.text);
  assert.match(replyOf(unwritten).notes.join(), /the face is not shown: presenter\.json could not be changed \(EACCES\)\.$/);

  await use(editor, 1);
  const allowRemoving = refusePaths(t, nodeFiles, 'rm', 'presenter.json');
  const voiceOnly = await use(editor, 1, { show_face: false });
  const cleared = await change(editor, '/api/take/clear', { scene_id: 'scn_01' });
  allowRemoving();
  assert.equal(firstScene(voiceOnly).face, 'shown');
  assert.deepEqual(replyOf(voiceOnly).notes, ['presenter.json could not be changed (EACCES), so the face chosen before is still in it.']);
  assert.equal(cleared.status, 200, cleared.text);
  assert.equal(firstScene(cleared).audio.state, 'none');
  assert.match(replyOf(cleared).notes.join(), /presenter\.json could not be changed \(EACCES\)/);
});

test('a scene that has lost its words, or got others, keeps the face with its sound', async (t) => {
  const editor = await openEditor(t, await freshJob());
  await editor.record('scn_01', camera, CAMERA_TYPE);
  await use(editor, 1);
  await editor.change('/api/save', saveBody(await editor.view(), { scn_01: 'Other words.' }));
  assert.equal((await editor.view()).scenes[0]?.face, 'shown');
  assert.equal(firstScene(await use(editor, 1, { accept_other_words: true })).face, 'shown');
});

test('the exported video shows the face in its corner, in step with the sound', async (t) => {
  const folder = await freshJob();
  const editor = await openEditor(t, folder);
  // The other scene needs some audio too.
  await makeSilence(editor);
  await editor.record('scn_01', camera, CAMERA_TYPE);
  await use(editor, 1);
  await change(editor, '/api/presenter', { corner: 'top_left', size: 'small' });

  let printed = '';
  const stream = { write: (text: string) => (printed += text) };
  assert.equal(await runRenderCommand([folder, '--size', '720p'], { stdout: stream, stderr: stream }), 0, printed);
  const videoPath = join(folder, 'video.mp4');
  const { rect } = JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8')).scenes[0].presenter;
  const faceArea = `crop=iw*${rect.w}:ih*${rect.h}:iw*${rect.x}:ih*${rect.y}`;
  const sceneFrames = 120;
  const white = changesOf((await brightnessByPicture(videoPath, faceArea)).slice(0, sceneFrames), 128);
  const loud = changesOf((await loudnessByFrame(videoPath)).slice(0, sceneFrames), 0.1);
  // The recording turns white and loud from 1 to 1.5 seconds, and from 2.5 to 3.
  assert.equal(white.length, 4, white.join());
  assert.equal(loud.length, 4, loud.join());
  for (const [index, frame] of [30, 45, 75, 90].entries()) {
    assert.ok(Math.abs((white[index] ?? 0) - frame) <= 1, `white: ${white}`);
    assert.ok(Math.abs((loud[index] ?? 0) - frame) <= 1, `loud: ${loud}`);
  }
});
