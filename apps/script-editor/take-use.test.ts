// Putting takes in use on the page, beside the other ways in which a scene gets its audio. The
// paid voice is a stand-in; nothing here can reach a network, and the key is not real.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { runVoiceCommand } from '../cli/src/voice-command.ts';
import { parseVideoPlan } from '../../packages/contracts/src/video-plan.ts';
import { runTestFfmpeg, toneWav } from '../media-executor/src/testing/audio.ts';
import { FAKE_KEY, fakeElevenLabs, neverAnswers, speechReply, toneMp3 } from '../media-executor/src/testing/fake-elevenlabs.ts';
import type { RecordedRequest } from '../media-executor/src/testing/fake-elevenlabs.ts';
import { writeFakeFfprobe } from '../media-executor/src/testing/fake-ffmpeg.ts';
import { writeMarkerJob } from '../media-executor/src/testing/marker-job.ts';
import { loadVoiceTrack } from '../media-executor/src/voice/voice-file.ts';
import type { VoiceRunView } from './script-types.ts';
import { NO_NETWORK, openEditor, saveBody } from './testing/editor-client.ts';
import type { Answer, EditorClient } from './testing/editor-client.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-take-use-'));
after(() => rm(scratch, { recursive: true, force: true }));
const markerJob = join(scratch, 'marker');
await writeMarkerJob(markerJob);
const webmPath = join(scratch, 'a.webm');
await runTestFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'libopus', `file:${webmPath}`]);
const webm = await readFile(webmPath);
const mp3 = await toneMp3(2);
const goodReply = (request: RecordedRequest): Response => new Response(JSON.stringify(speechReply(request.text, mp3, 2)));

let copyCount = 0;
async function freshJob(): Promise<string> {
  copyCount += 1;
  const folder = join(scratch, `copy-${copyCount}`);
  await cp(markerJob, folder, { recursive: true });
  return folder;
}

const replyOf = (answer: Answer): any => JSON.parse(Buffer.from(answer.text, 'latin1').toString('utf8'));

async function use(editor: EditorClient, scene_id: string, take: number, accept_other_words = false): Promise<Answer> {
  return editor.change('/api/take/use', { base_fingerprint: (await editor.view()).fingerprint, scene_id, take, accept_other_words });
}

async function clear(editor: EditorClient, scene_id: string): Promise<Answer> {
  return editor.change('/api/take/clear', { base_fingerprint: (await editor.view()).fingerprint, scene_id });
}

async function preview(editor: EditorClient): Promise<any> {
  const choice = { base_fingerprint: (await editor.view()).fingerprint, voice: 'voice123', model: 'eleven_multilingual_v2' };
  return { choice, ...replyOf(await editor.change('/api/voice/preview', choice)) };
}

async function finishRun(editor: EditorClient): Promise<void> {
  while (true) {
    const run = replyOf(await editor.send('GET', '/api/voice/run')) as VoiceRunView;
    if (run.state === 'finished') {
      assert.ok(run.succeeded, run.lines.join('\n'));
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function sendPaid(editor: EditorClient): Promise<number> {
  const { choice, digest, sceneCount } = await preview(editor);
  assert.equal((await editor.change('/api/voice/send', { ...choice, digest })).status, 200);
  await finishRun(editor);
  return sceneCount;
}

async function trackStatus(folder: string): Promise<string> {
  const plan = parseVideoPlan(JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8')));
  return (await loadVoiceTrack(folder, plan)).status;
}

// The voice command as a person runs it in a terminal beside the page.
async function terminalVoice(folder: string, fetch: typeof globalThis.fetch, options: string[]): Promise<{ exitCode: number; stderr: string }> {
  let stderr = '';
  const io = { stdout: { write: () => true }, stderr: { write: (text: string) => (stderr += text) } };
  const exitCode = await runVoiceCommand([folder, ...options], io, { environment: { elevenLabsApiKey: FAKE_KEY, fetch } });
  return { exitCode, stderr };
}

test('a take in use is the audio of its scene, and the page says which one it is', async (t) => {
  const folder = await freshJob();
  const editor = await openEditor(t, folder);
  await editor.record('scn_01', webm);
  await editor.record('scn_01', webm.subarray(0));
  await writeFile(join(folder, 'voice/scn_01.mp3'), mp3);
  const [before] = (await editor.view()).scenes;
  const used = await use(editor, 'scn_01', 1);
  assert.equal(used.status, 200, used.text);
  const [scene, next] = replyOf(used).view.scenes;
  assert.deepEqual([scene.audio.state, scene.length, next.audio.state], ['recorded', { seconds: 1.2, from: 'audio' }, 'none']);
  assert.deepEqual(scene.takes.map((take: any) => [take.number, take.origin]), [[3, 'added'], [2, 'recorded'], [1, 'recorded']]);
  assert.equal(scene.takes.filter((take: any) => take.inUse).length, 1);
  // The recording sets the scene's length in the video, but not the length that the plan gave it.
  assert.deepEqual([scene.usesRecording, next.usesRecording, scene.plannedSeconds], [true, false, before?.plannedSeconds]);
  assert.notEqual(scene.plannedSeconds, scene.length.seconds);

  // The person's own .mp3, which the first take replaced, is still there to go back to.
  const own = replyOf(await use(editor, 'scn_01', 3)).view.scenes[0];
  assert.deepEqual(own.takes.map((take: any) => take.inUse), [true, false, false]);
  assert.ok((await readFile(join(folder, 'voice/scn_01.mp3'))).equals(mp3));

  // It stays the take in use when the words change, and only a changed file is no take.
  const changed = replyOf(await editor.change('/api/save', saveBody(await editor.view(), { scn_01: 'Other words.' }))).view.scenes[0];
  assert.deepEqual([changed.audio.state, changed.takes[0].inUse, changed.takes[0].forTheseWords], ['outdated', true, false]);
  await writeFile(join(folder, 'voice/scn_01.mp3'), 'x');
  assert.equal((await editor.view()).scenes[0]?.takes[0]?.inUse, false);
});

test('a recording that a second editor keeps during an upload stays in the list', async (t) => {
  const folder = await freshJob();
  await mkdir(join(folder, 'voice'));
  await writeFile(join(folder, 'voice/scn_01.mp3'), mp3);
  const uploading = await openEditor(t, folder);
  const other = await openEditor(t, folder);
  await other.record('scn_01', webm);
  const headers = { origin: uploading.origin, 'x-script-token': uploading.token, 'content-type': 'audio/webm', 'x-take-scene': 'scn_01', 'x-take-plan': (await uploading.view()).fingerprint, 'content-length': String(webm.length) };
  const upload = httpRequest(`${uploading.origin}/api/take`, { method: 'POST', headers, agent: false });
  const answered = once(upload, 'response') as Promise<[IncomingMessage]>;
  await new Promise((resolve) => upload.write(webm.subarray(0, 500), resolve));
  // Time for the first editor to have begun with it.
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((await use(other, 'scn_01', 1)).status, 200);
  upload.end(webm.subarray(500));
  const [response] = await answered;
  response.resume();
  assert.equal(response.statusCode, 200);
  const takes = (await uploading.view()).scenes[0]?.takes ?? [];
  assert.deepEqual(takes.map((take) => [take.number, take.origin]), [[3, 'recorded'], [2, 'added'], [1, 'recorded']]);
});

test('a take of other words is used only when the person accepts that', async (t) => {
  const editor = await openEditor(t, await freshJob());
  await editor.record('scn_01', webm);
  await editor.change('/api/save', saveBody(await editor.view(), { scn_01: 'Other words.' }));
  const refused = await use(editor, 'scn_01', 1);
  assert.equal(refused.status, 422);
  assert.match(replyOf(refused).messages[0], /^Take 1 of scene 1 was recorded for other words/);
  const { audio } = replyOf(await use(editor, 'scn_01', 1, true)).view.scenes[0];
  assert.deepEqual([audio.state, audio.message], ['recorded', 'This is your own recording. It was made for other words, and you chose to use it for these.']);
  await editor.record('scn_01', webm);
  assert.match(replyOf(await use(editor, 'scn_01', 2)).view.scenes[0].audio.message, /made for these words/);
});

test('one recorded scene and the rest by the paid voice: the recording is never sent', async (t) => {
  const folder = await freshJob();
  const service = fakeElevenLabs(goodReply);
  const editor = await openEditor(t, folder, { voice: { elevenLabsApiKey: FAKE_KEY, fetch: service.fetch } });
  await editor.record('scn_01', webm);
  await use(editor, 'scn_01', 1);
  assert.equal(await trackStatus(folder), 'refused');
  assert.equal(await sendPaid(editor), 1);
  assert.equal(service.requests.length, 1);
  assert.deepEqual((await editor.view()).scenes.map((scene) => scene.audio.state), ['recorded', 'matches', 'no_words']);
  assert.equal(await trackStatus(folder), 'ready');

  // Without the recording the scene is one to send, and the other scene is not.
  assert.equal(replyOf(await clear(editor, 'scn_01')).view.scenes[0].audio.state, 'none');
  assert.equal((await preview(editor)).sceneCount, 1);
});

test('a recording whose words have changed stops the paid voice until the person chooses it again', async (t) => {
  const folder = await freshJob();
  const service = fakeElevenLabs(goodReply);
  const editor = await openEditor(t, folder, { voice: { elevenLabsApiKey: FAKE_KEY, fetch: service.fetch } });
  await editor.record('scn_01', webm);
  await use(editor, 'scn_01', 1);
  const shownBefore = await preview(editor);
  await editor.change('/api/save', saveBody(await editor.view(), { scn_01: 'Other words.' }));
  const voiceFile = await readFile(join(folder, 'voice.json'), 'utf8');

  // Neither the preview nor a run that was approved before the words changed.
  const refused = await preview(editor);
  assert.equal(refused.ok, false);
  assert.match(refused.messages.join('\n'), /^Cannot make the voice track.*\n {2}Scene 1: its recording "voice\/scn_01\.wav" was made for other words than the scene has now; record it again, or choose that take again .*\nNothing was sent\.$/);
  const command = await terminalVoice(folder, service.fetch, ['--driver', 'elevenlabs', '--voice', 'voice123', '--confirm-cost', shownBefore.digest]);
  assert.equal(command.exitCode, 1);
  assert.match(command.stderr, /"scn_01": its recording .* other words/);
  assert.equal(service.requests.length, 0);
  assert.equal(await readFile(join(folder, 'voice.json'), 'utf8'), voiceFile);
  assert.equal((await editor.view()).scenes[0]?.audio.state, 'outdated');

  // Accepted for the words as they are now, so from here on it is like any other recording.
  assert.equal((await use(editor, 'scn_01', 1, true)).status, 200);
  assert.equal(await sendPaid(editor), 1);
  assert.equal(service.requests.length, 1);
  assert.equal(await trackStatus(folder), 'ready');
  assert.equal((await terminalVoice(folder, service.fetch, ['--driver', 'files'])).exitCode, 0);
});

test('the files driver takes only recordings that belong to the words, or that are no take', async (t) => {
  const folder = await freshJob();
  const editor = await openEditor(t, folder);
  const filesRun = () => terminalVoice(folder, NO_NETWORK, ['--driver', 'files']);
  await editor.record('scn_01', webm);
  await use(editor, 'scn_01', 1);
  await writeFile(join(folder, 'voice/scn_02.wav'), toneWav(300, 1000));
  assert.equal((await filesRun()).exitCode, 0);

  await editor.change('/api/save', saveBody(await editor.view(), { scn_01: 'Other words.', scn_02: 'Others too.' }));
  const refused = await filesRun();
  assert.equal(refused.exitCode, 1);
  assert.match(refused.stderr, /"scn_01": its recording/);
  assert.doesNotMatch(refused.stderr, /scn_02/);

  // Without the list nobody can tell whether it is such a take.
  const list = await readFile(join(folder, 'takes.json'), 'utf8');
  await writeFile(join(folder, 'takes.json'), '{');
  assert.match((await filesRun()).stderr, /takes\.json cannot be used/);
  await writeFile(join(folder, 'takes.json'), list);

  // A file that the person puts there is their own statement, as before.
  await writeFile(join(folder, 'voice/scn_01.wav'), toneWav(500, 1000));
  assert.equal((await filesRun()).exitCode, 0);
  assert.equal(await trackStatus(folder), 'ready');
});

test('a recording can take the place of paid audio, which comes back after clearing without being sent', async (t) => {
  const folder = await freshJob();
  const service = fakeElevenLabs(goodReply);
  const editor = await openEditor(t, folder, { voice: { elevenLabsApiKey: FAKE_KEY, fetch: service.fetch } });
  assert.equal(await sendPaid(editor), 2);
  await editor.record('scn_01', webm);
  assert.equal(replyOf(await use(editor, 'scn_01', 1)).view.scenes[0].audio.state, 'recorded');
  assert.equal(await trackStatus(folder), 'ready');
  const cleared = replyOf(await clear(editor, 'scn_01')).view.scenes;
  assert.deepEqual([cleared[0].audio.state, cleared[1].audio.state, cleared[0].takes[0].inUse], ['none', 'matches', false]);
  assert.equal((await preview(editor)).kind, 'complete');
  assert.deepEqual((await editor.view()).scenes.map((scene) => scene.audio.state), ['matches', 'matches', 'no_words']);
  assert.equal(service.requests.length, 2);
});

test('a take used after silence was made replaces only the silence of its scene', async (t) => {
  const folder = await freshJob();
  const editor = await openEditor(t, folder);
  await editor.record('scn_01', webm);
  await editor.change('/api/voice/free', { base_fingerprint: (await editor.view()).fingerprint, driver: 'silence' });
  await finishRun(editor);
  const { scenes } = replyOf(await use(editor, 'scn_01', 1)).view;
  assert.deepEqual(scenes.map((scene: any) => scene.audio.state), ['recorded', 'silent', 'no_words']);
  assert.equal(await trackStatus(folder), 'ready');
});

test('silence made after a take was used replaces it too, and the take is there to go back to', async (t) => {
  const folder = await freshJob();
  const editor = await openEditor(t, folder);
  await editor.record('scn_01', webm);
  await use(editor, 'scn_01', 1);
  await editor.change('/api/voice/free', { base_fingerprint: (await editor.view()).fingerprint, driver: 'silence' });
  await finishRun(editor);
  const { scenes: silent } = await editor.view();
  assert.deepEqual(silent.map((scene) => scene.audio.state), ['silent', 'silent', 'no_words']);
  assert.deepEqual(silent[0]?.takes.map((take) => [take.number, take.inUse]), [[1, false]]);

  const { scenes } = replyOf(await use(editor, 'scn_01', 1)).view;
  assert.deepEqual(scenes.map((scene: any) => scene.audio.state), ['recorded', 'silent', 'no_words']);
  assert.equal(await trackStatus(folder), 'ready');
});

test('a recording that a voice run would still take can be taken off, also when voice.json does not name it', async (t) => {
  const folder = await freshJob();
  const editor = await openEditor(t, folder);
  const canStop = async (): Promise<unknown[]> => (await editor.view()).scenes.map((scene) => scene.usesRecording);
  await editor.record('scn_01', webm);
  assert.deepEqual(await canStop(), [false, false, false]);
  await use(editor, 'scn_01', 1);
  await editor.change('/api/voice/free', { base_fingerprint: (await editor.view()).fingerprint, driver: 'silence' });
  await finishRun(editor);
  // Silence has replaced the entry, but the file still lies where the voice command looks for it.
  assert.deepEqual(await canStop(), [true, false, false]);
  const { scenes } = replyOf(await clear(editor, 'scn_01')).view;
  assert.deepEqual([scenes[0].usesRecording, scenes[0].audio.state, scenes[0].takes.length], [false, 'silent', 1]);

  // One that the person put there, and a folder that cannot be looked into.
  await writeFile(join(folder, 'voice/scn_02.mp3'), mp3);
  assert.deepEqual(await canStop(), [false, true, false]);
  await rm(join(folder, 'voice'), { recursive: true });
  await writeFile(join(folder, 'voice'), 'no folder');
  assert.deepEqual(await canStop(), [false, false, false]);
});

test('while audio is made, or another command holds the voice lock, no recording is changed', async (t) => {
  const folder = await freshJob();
  const service = fakeElevenLabs(neverAnswers);
  const editor = await openEditor(t, folder, { voice: { elevenLabsApiKey: FAKE_KEY, fetch: service.fetch, lastReplyWaitMs: 50 } });
  await editor.record('scn_01', webm);
  await mkdir(join(folder, 'voice'), { recursive: true });
  await writeFile(join(folder, 'voice/scn_02.wav'), toneWav(300, 1000));

  await writeFile(join(folder, 'voice.lock'), '1\n');
  for (const refused of [await use(editor, 'scn_01', 1), await clear(editor, 'scn_02')]) {
    assert.equal(refused.status, 422);
    assert.match(replyOf(refused).messages.join('\n'), /Another voice command.*\nThe recordings were not changed\.$/);
  }
  assert.deepEqual((await readdir(join(folder, 'voice'))).sort(), ['scn_02.wav', 'takes']);
  await rm(join(folder, 'voice.lock'));

  const { choice, digest } = await preview(editor);
  assert.equal((await editor.change('/api/voice/send', { ...choice, digest })).status, 200);
  for (const busy of [await editor.record('scn_01', webm), await use(editor, 'scn_01', 1), await clear(editor, 'scn_02')]) {
    assert.deepEqual([busy.status, replyOf(busy).reason], [409, 'busy']);
  }
  await editor.server.close('SIGINT');
  assert.deepEqual((await readdir(join(folder, 'voice/takes'), { recursive: true })).sort(), ['scn_01', 'scn_01/take-1.wav']);
});

test('the voice lock says that a recording is being changed, not that a voice is made', async (t) => {
  const folder = await freshJob();
  const seen = join(folder, 'seen-lock');
  // Measuring happens while the lock is held.
  const ffprobe = await writeFakeFfprobe(`cp '${join(folder, 'voice.lock')}' '${seen}' 2>/dev/null\nexec "$REAL" "$@"`);
  const editor = await openEditor(t, folder, { tools: { ffprobe } });
  await editor.record('scn_01', webm);
  assert.equal((await use(editor, 'scn_01', 1)).status, 200);
  assert.equal(await readFile(seen, 'utf8'), `${process.pid} recordings\n`);
});

test('a request of another shape, or for another plan, changes nothing', async (t) => {
  const editor = await openEditor(t, await freshJob());
  await editor.record('scn_01', webm);
  const good = { base_fingerprint: (await editor.view()).fingerprint, scene_id: 'scn_01', take: 1, accept_other_words: false };
  for (const body of [null, {}, { ...good, take: '1' }, { ...good, take: 0 }, { ...good, take: 1.5 }, { ...good, accept_other_words: undefined }, { ...good, file: '/' }]) {
    assert.equal((await editor.change('/api/take/use', body)).status, 422, JSON.stringify(body));
  }
  assert.match(replyOf(await editor.change('/api/take/use', { ...good, take: 9 })).messages[0], /^Scene 1 has no take 9/);
  for (const [path, body] of [['/api/take/use', good], ['/api/take/clear', { base_fingerprint: '', scene_id: 'scn_01' }]] as const) {
    const conflict = await editor.change(path, { ...body, base_fingerprint: 'another' });
    assert.deepEqual([conflict.status, replyOf(conflict).reason], [409, 'conflict']);
  }
  assert.equal((await editor.view()).scenes[0]?.audio.state, 'none');
});
