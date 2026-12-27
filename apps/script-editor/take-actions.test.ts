// Recording on the page: what is sent, what is kept, and what is refused. The recordings are made
// by FFmpeg in the formats that browsers write.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import type { ClientRequest, IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { TestContext } from 'node:test';
import { runTestFfmpeg } from '../media-executor/src/testing/audio.ts';
import { writeFakeFfmpeg } from '../media-executor/src/testing/fake-ffmpeg.ts';
import { writeMarkerJob } from '../media-executor/src/testing/marker-job.ts';
import { MAX_CLIP_BYTES } from '../media-executor/src/voice/voice-file.ts';
import { saveBody as saveRequestBody } from './request-guard.ts';
import type { SceneView } from './script-types.ts';
import { openEditor, saveBody } from './testing/editor-client.ts';
import type { Answer, EditorClient } from './testing/editor-client.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-take-actions-'));
after(() => rm(scratch, { recursive: true, force: true }));
const markerJob = join(scratch, 'marker');
await writeMarkerJob(markerJob);

async function recording(name: string, seconds: number, output: string[]): Promise<Buffer> {
  const path = join(scratch, name);
  await runTestFfmpeg(['-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`, ...output, `file:${path}`]);
  return readFile(path);
}
const webm = await recording('a.webm', 1, ['-c:a', 'libopus', '-live', '1']);
const ogg = await recording('a.ogg', 1.5, ['-c:a', 'libopus']);
const mp4 = await recording('a.mp4', 2, ['-c:a', 'aac', '-movflags', 'frag_keyframe+empty_moov']);

let copyCount = 0;
async function freshJob(): Promise<string> {
  copyCount += 1;
  const folder = join(scratch, `copy-${copyCount}`);
  await cp(markerJob, folder, { recursive: true });
  return folder;
}

const replyOf = (answer: Answer): any => JSON.parse(Buffer.from(answer.text, 'latin1').toString('utf8'));
const messagesOf = (answer: Answer): string => replyOf(answer).messages.join('\n');

async function sceneOf(editor: EditorClient, index = 0): Promise<SceneView> {
  return (await editor.view()).scenes[index] as SceneView;
}

// Everything in the job folder but its pictures: a refusal must leave it as it was.
async function namesIn(folder: string): Promise<string[]> {
  return (await readdir(folder, { recursive: true })).filter((name) => !name.startsWith('assets')).sort();
}

// Not the shared temporary folder: other test files upload at the same time.
const uploadsFolder = join(scratch, 'uploads');
await mkdir(uploadsFolder);
const uploadsLeft = (): Promise<string[]> => readdir(uploadsFolder);

test('webm, ogg and mp4 recordings become takes that can be played, and nothing is put in use', async (t) => {
  const folder = await freshJob();
  const editor = await openEditor(t, folder, { uploadsFolder });
  assert.deepEqual((await editor.view()).scenes.map((scene) => [scene.takes.length, scene.canRecord]), [[0, true], [0, true], [0, false]]);
  const types = [['audio/webm;codecs=opus', webm], ['audio/ogg; codecs=opus', ogg], ['Audio/MP4', mp4]] as const;
  for (const [index, [type, body]] of types.entries()) {
    const answer = await editor.record('scn_01', body, { 'content-type': type });
    assert.equal(answer.status, 200, answer.text);
    const reply = replyOf(answer);
    assert.deepEqual([reply.ok, reply.take, reply.notes], [true, index + 1, []]);
    assert.equal(reply.view.scenes[0].takes[0].number, index + 1);
  }
  const scene = await sceneOf(editor);
  assert.equal(scene.audio.state, 'none');
  assert.deepEqual(scene.takes.map(({ number, inUse, forTheseWords, origin }) => [number, inUse, forTheseWords, origin]), [[3, false, true, 'recorded'], [2, false, true, 'recorded'], [1, false, true, 'recorded']]);
  assert.ok(Math.abs((scene.takes[2]?.seconds ?? 0) - 1) < 0.1);
  const played = await editor.send('GET', scene.takes[0]?.url ?? '');
  assert.deepEqual([played.status, played.headers['content-type'], played.text.slice(0, 4)], [200, 'audio/wav', 'RIFF']);
  assert.ok(!(await readdir(folder)).includes('voice.json'));
  assert.deepEqual(await uploadsLeft(), []);

  // A take whose file is gone is left out.
  await rm(join(folder, 'voice/takes/scn_01/take-2.wav'));
  assert.deepEqual((await sceneOf(editor)).takes.map((take) => take.number), [3, 1]);
});

test('a recording that cannot be used is refused in words, and nothing is kept', async (t) => {
  const folder = await freshJob();
  const editor = await openEditor(t, folder, { uploadsFolder });
  const before = await namesIn(folder);
  const long = await recording('long.webm', 125, ['-c:a', 'libopus', '-b:a', '6k']);
  const cases: [string | Buffer, RegExp][] = [
    ['', /recording is empty/],
    ['not a recording', /could not be read as sound/],
    [Buffer.alloc(100_000, 7), /could not be read as sound/],
    [long, /The audio of scene 1 lasts 125.* at most 120 seconds.*Nothing was saved/],
  ];
  for (const [body, expected] of cases) {
    const refused = await editor.record('scn_01', body);
    assert.equal(refused.status, 422);
    assert.match(messagesOf(refused), expected);
  }
  const tooLarge = await editor.record('scn_01', Buffer.alloc(MAX_CLIP_BYTES + 1));
  assert.equal(tooLarge.status, 413);
  assert.match(tooLarge.text, /larger than 100 MB/);
  assert.deepEqual(await namesIn(folder), before);
  assert.deepEqual(await uploadsLeft(), []);
});

test('a recording that is sent again, because the answer was lost, is one take', async (t) => {
  const folder = await freshJob();
  const editor = await openEditor(t, folder, { uploadsFolder });
  const [first, second] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
  const takeOf = async (change = {}) => replyOf(await editor.record('scn_01', webm, change)).take;
  assert.equal(await takeOf({ 'x-take-recording': first }), 1);
  assert.equal(await takeOf({ 'x-take-recording': first }), 1);
  assert.deepEqual(await readdir(join(folder, 'voice/takes/scn_01')), ['take-1.wav']);
  // Another recording is a take of its own, also when it sounds the same.
  assert.equal(await takeOf({ 'x-take-recording': second }), 2);
  assert.equal(await takeOf(), 3);
  assert.equal((await sceneOf(editor)).takes.length, 3);
  // A try that failed is not remembered.
  const third = { 'x-take-recording': '33333333-3333-4333-8333-333333333333' };
  assert.equal((await editor.record('scn_01', 'not a recording', third)).status, 422);
  assert.equal(await takeOf(third), 4);
  assert.equal((await editor.record('scn_01', webm, { 'x-take-recording': 'x' })).status, 422);
});

test('a page of another job folder changes nothing here, also when the folder is an equal copy', async (t) => {
  const folder = await freshJob();
  const copy = await freshJob();
  const [first, other] = [await openEditor(t, folder), await openEditor(t, copy)];
  const { jobId, fingerprint } = await first.view();
  const otherView = await other.view();
  assert.equal(otherView.fingerprint, fingerprint);
  assert.notEqual(otherView.jobId, jobId);
  // The same folder has the same id after a restart, whatever way leads to it.
  const link = join(scratch, 'link-to-the-first');
  await symlink(folder, link);
  assert.equal((await (await openEditor(t, link)).view()).jobId, jobId);

  const before = await namesIn(copy);
  const refused = await other.record('scn_01', webm, { 'x-script-job': jobId });
  assert.equal(refused.status, 422);
  assert.match(messagesOf(refused), /now works on another job folder.*nothing was changed/);
  const headers = { origin: other.origin, 'x-script-token': other.token, 'content-type': 'application/json', 'x-script-job': jobId };
  const save = JSON.stringify(saveBody(otherView, { scn_01: 'Words for the first folder.' }));
  assert.equal((await other.send('POST', '/api/save', headers, save)).status, 422);
  assert.deepEqual(await namesIn(copy), before);
  assert.equal((await other.view()).fingerprint, fingerprint);
  assert.equal((await other.record('scn_01', webm, { 'x-script-job': otherView.jobId })).status, 200);
});

test('an upload that breaks off saves nothing, and the editor goes on', async (t) => {
  const folder = await freshJob();
  const editor = await openEditor(t, folder, { uploadsFolder });
  const { fingerprint } = await editor.view();
  const headers = { origin: editor.origin, 'x-script-token': editor.token, 'content-type': 'audio/webm', 'x-take-scene': 'scn_01', 'x-take-plan': fingerprint, 'content-length': String(webm.length) };
  let uploadsSeen: string[] = [];
  const breakOff = async (upload: ClientRequest): Promise<void> => {
    uploadsSeen = await uploadsLeft();
    upload.destroy();
  };
  await new Promise<void>((resolve) => {
    const upload = httpRequest(`${editor.origin}/api/take`, { method: 'POST', headers, agent: false });
    upload.on('error', () => resolve());
    upload.write(webm.subarray(0, webm.length - 10), () => setTimeout(() => void breakOff(upload), 100));
    upload.on('close', () => resolve());
  });
  // The broken upload had a folder of its own there, or the check at the end would say nothing.
  assert.equal(uploadsSeen.length, 1);
  let answer = await editor.record('scn_01', webm);
  while (answer.status === 409) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    answer = await editor.record('scn_01', webm);
  }
  assert.equal(replyOf(answer).take, 1);
  assert.deepEqual(await uploadsLeft(), []);
  assert.equal(editor.terminal(), '');
});

// Sends a little of a recording again and again, as a very slow browser would.
function trickle(t: TestContext, address: string, headers: Record<string, string>): { closed: Promise<unknown> } {
  const upload = httpRequest(address, { method: 'POST', headers, agent: false });
  const timer = setInterval(() => upload.write(webm.subarray(0, 20)), 20);
  // Being cut off is an error for this side, and what these tests wait for.
  upload.on('error', () => undefined);
  const closed = new Promise((resolve) => upload.on('close', resolve));
  void closed.then(() => clearInterval(timer));
  // Also when the test fails before that.
  t.signal.addEventListener('abort', () => upload.destroy());
  return { closed };
}

test('ending the editor cuts off an upload that is still going on', { timeout: 20_000 }, async (t) => {
  const folder = await freshJob();
  const editor = await openEditor(t, folder, { uploadsFolder });
  const headers = { origin: editor.origin, 'x-script-token': editor.token, 'content-type': 'audio/webm', 'x-take-scene': 'scn_01', 'x-take-plan': (await editor.view()).fingerprint };
  const upload = trickle(t, `${editor.origin}/api/take`, headers);
  while ((await uploadsLeft()).length === 0) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(await editor.server.close('SIGINT'), 0);
  await upload.closed;
  assert.deepEqual(await uploadsLeft(), []);
  assert.ok(!(await readdir(folder)).includes('takes.json'));
  assert.equal(editor.terminal(), '');
});

test('an upload has a time limit for each pause and one for all of it', { timeout: 20_000 }, async (t) => {
  const limits = [{ pauseMs: 60_000, totalMs: 300 }, { pauseMs: 5, totalMs: 60_000 }];
  for (const [index, limit] of limits.entries()) {
    const server = createServer();
    t.after(() => server.closeAllConnections());
    const asked = once(server, 'request') as Promise<[IncomingMessage]>;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const upload = trickle(t, `http://127.0.0.1:${port}/`, {});
    const [request] = await asked;
    await assert.rejects(saveRequestBody(request, join(scratch, `slow-${index}`), MAX_CLIP_BYTES, { limits: limit }));
    await upload.closed;
    server.close();
  }
});

test('a scene that cannot be recorded is refused before its id is used as a path', async (t) => {
  const folder = await freshJob();
  const plan = JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8'));
  plan.scenes[1].id = '../../evil';
  await writeFile(join(folder, 'plan.json'), JSON.stringify(plan));
  const editor = await openEditor(t, folder);
  assert.deepEqual((await editor.view()).scenes.map((scene) => scene.canRecord), [true, false, false]);
  const before = await namesIn(folder);
  const cases: [string, RegExp][] = [['../../evil', /cannot name a recording/], ['scn_09', /no scene "scn_09"/], ['scn_03', /no words in scene 3/], ['__proto__', /no scene/]];
  for (const [id, expected] of cases) {
    const { fingerprint } = await editor.view();
    for (const refused of [await editor.record(id, webm), await editor.change('/api/take/use', { base_fingerprint: fingerprint, scene_id: id, take: 1, accept_other_words: true })]) {
      assert.equal(refused.status, 422);
      assert.match(messagesOf(refused), expected);
    }
  }
  const conflict = await editor.record('scn_01', webm, { 'x-take-plan': 'another' });
  assert.deepEqual([conflict.status, replyOf(conflict).reason], [409, 'conflict']);
  const { 'x-take-plan': _plan, ...without } = { 'x-take-plan': '', origin: editor.origin, 'x-script-token': editor.token, 'content-type': 'audio/webm', 'x-take-scene': 'scn_01' };
  assert.equal((await editor.send('POST', '/api/take', without, webm)).status, 422);
  assert.deepEqual(await namesIn(folder), before);
});

test('a takes folder that leads outside, a broken takes.json and a missing FFmpeg refuse the recording', async (t) => {
  const outside = await mkdtemp(join(scratch, 'outside-'));
  for (const linked of ['voice', 'voice/takes', 'voice/takes/scn_01']) {
    const folder = await freshJob();
    await mkdir(join(folder, linked, '..'), { recursive: true });
    await symlink(outside, join(folder, linked));
    assert.match(messagesOf(await (await openEditor(t, folder)).record('scn_01', webm)), /leads outside the job folder/);
    assert.deepEqual(await readdir(outside), []);
  }

  const broken = await freshJob();
  await writeFile(join(broken, 'takes.json'), '{');
  const editor = await openEditor(t, broken);
  assert.deepEqual((await sceneOf(editor)).takes, []);
  assert.match((await editor.view()).takesProblem ?? '', /^takes\.json cannot be used \(it cannot be read as JSON\), so no take can be shown, saved or used\. Repair/);
  assert.match(messagesOf(await editor.record('scn_01', webm)), /^takes\.json cannot be used/);
  assert.equal(await readFile(join(broken, 'takes.json'), 'utf8'), '{');

  const withoutFfmpeg = await openEditor(t, await freshJob(), { tools: { ffmpeg: join(scratch, 'none') } });
  assert.match(messagesOf(await withoutFfmpeg.record('scn_01', webm)), /^FFmpeg was not found/);
});

test('a take that lost sound says so when it is saved and as long as it is used', async (t) => {
  // FFmpeg converts it and says that something could not be read.
  const complainingFfmpeg = await writeFakeFfmpeg('echo "Error while decoding" >&2\nexec "$REAL" "$@"');
  const editor = await openEditor(t, await freshJob(), { tools: { ffmpeg: complainingFfmpeg } });
  assert.match(replyOf(await editor.record('scn_01', webm)).notes[0], /some sound may be missing/);
  const choice = { base_fingerprint: (await editor.view()).fingerprint, scene_id: 'scn_01', take: 1, accept_other_words: false };
  await editor.change('/api/take/use', choice);
  assert.match((await sceneOf(editor)).audio.message, /may be damaged/);
});

test('a take of earlier words says so', async (t) => {
  const editor = await openEditor(t, await freshJob());
  await editor.record('scn_01', webm);
  await editor.change('/api/save', saveBody(await editor.view(), { scn_01: 'Other words.' }));
  await editor.record('scn_01', webm);
  assert.deepEqual((await sceneOf(editor)).takes.map((take) => take.forTheseWords), [true, false]);
  assert.equal((await editor.view()).takesProblem, null);
});

test('a take belongs to the words that were read, also when the plan has got others meanwhile', async (t) => {
  const editor = await openEditor(t, await freshJob());
  const { wordsSha256 } = await sceneOf(editor);
  await editor.change('/api/save', saveBody(await editor.view(), { scn_01: 'Other words.' }));
  const reply = replyOf(await editor.record('scn_01', webm, { 'x-take-words': wordsSha256 }));
  assert.equal(reply.view.scenes[0].takes[0].forTheseWords, false);
  const now = replyOf(await editor.record('scn_01', webm, { 'x-take-words': reply.view.scenes[0].wordsSha256 }));
  assert.equal(now.view.scenes[0].takes[0].forTheseWords, true);
  assert.equal((await editor.record('scn_01', webm, { 'x-take-words': 'Other words.' })).status, 422);
});
