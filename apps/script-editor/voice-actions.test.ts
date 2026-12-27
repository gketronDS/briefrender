// The editor's voice buttons, against a fake ElevenLabs. Nothing here can reach a network, and the
// key is not real.
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { runCli } from '../cli/src/cli.ts';
import { FAKE_KEY, fakeElevenLabs, neverAnswers, speechReply, toneMp3 } from '../media-executor/src/testing/fake-elevenlabs.ts';
import type { RecordedRequest } from '../media-executor/src/testing/fake-elevenlabs.ts';
import { writeMarkerJob } from '../media-executor/src/testing/marker-job.ts';
import type { ScriptView, VoiceRunView } from './script-types.ts';
import { openEditor, saveBody } from './testing/editor-client.ts';
import type { EditorClient } from './testing/editor-client.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-script-voice-'));
after(() => rm(scratch, { recursive: true, force: true }));
const markerJob = join(scratch, 'marker');
await writeMarkerJob(markerJob);
const mp3 = await toneMp3(2);
const goodReply = (request: RecordedRequest): Response => new Response(JSON.stringify(speechReply(request.text, mp3, 2)));

let copyCount = 0;
async function freshJob(): Promise<string> {
  copyCount += 1;
  const folder = join(scratch, `copy-${copyCount}`);
  await cp(markerJob, folder, { recursive: true });
  return folder;
}

const choiceFor = (view: ScriptView) => ({ base_fingerprint: view.fingerprint, voice: 'voice123', model: 'eleven_multilingual_v2' });

async function preview(editor: EditorClient): Promise<{ choice: ReturnType<typeof choiceFor>; reply: any }> {
  const choice = choiceFor(await editor.view());
  return { choice, reply: JSON.parse((await editor.change('/api/voice/preview', choice)).text) };
}

async function finishedRun(editor: EditorClient): Promise<Extract<VoiceRunView, { state: 'finished' }>> {
  while (true) {
    const answer = await editor.send('GET', '/api/voice/run');
    const run = JSON.parse(answer.text) as VoiceRunView;
    if (run.state === 'finished') {
      return run;
    }
    assert.equal(run.state, 'running');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function everyText(folder: string): Promise<string> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  const texts = entries.filter((entry) => entry.isFile()).map((entry) => readFile(join(entry.parentPath, entry.name), 'latin1'));
  return (await Promise.all(texts)).join('\n');
}

test('a preview shows the scenes and the highest cost, and sends nothing', async (t) => {
  const service = fakeElevenLabs(goodReply);
  const editor = await openEditor(t, await freshJob(), { voice: { fetch: service.fetch } });
  const { reply } = await preview(editor);
  assert.deepEqual([reply.kind, reply.sceneCount, reply.maxCost], ['preview', 2, '$0.0071']);
  assert.ok(reply.lines.some((line: string) => /^  Scene 1: \d+ characters$/.test(line)), reply.lines.join('\n'));
  assert.ok(reply.lines.includes('Total: 2 request(s), 88 characters, at most $0.0071'));
  // How to approve on the command line is of no use on a page.
  assert.ok(!reply.lines.join('\n').includes('--confirm-cost'));
  assert.equal(service.requests.length, 0);
});

test('an approval sends once: a double click, a replay and another digest send nothing', async (t) => {
  const folder = await freshJob();
  const service = fakeElevenLabs(goodReply);
  const editor = await openEditor(t, folder, { voice: { elevenLabsApiKey: FAKE_KEY, fetch: service.fetch } });
  const { choice, reply } = await preview(editor);
  const send = { ...choice, digest: reply.digest };

  const wrong = await editor.change('/api/voice/send', { ...send, digest: '0'.repeat(64) });
  assert.equal(wrong.status, 422);
  assert.match(wrong.text, /not the cost that was shown last/);
  assert.equal(service.requests.length, 0);

  const clicks = await Promise.all([1, 2, 3].map(() => editor.change('/api/voice/send', send)));
  assert.deepEqual(clicks.map((answer) => answer.status).sort(), [200, 409, 409]);
  const run = await finishedRun(editor);
  assert.equal(run.succeeded, true, run.lines.join('\n'));
  assert.equal(service.requests.length, 2);
  assert.deepEqual((await editor.view()).scenes.map((scene) => scene.audio.state), ['matches', 'matches', 'no_words']);
  // The voice of the paid clips is offered for the next run.
  assert.equal((await editor.view()).voice.voice, 'voice123');

  const replay = await editor.change('/api/voice/send', send);
  assert.equal(replay.status, 422);
  assert.equal(service.requests.length, 2);
});

test('only the scene whose words changed is sent again', async (t) => {
  const service = fakeElevenLabs(goodReply);
  const editor = await openEditor(t, await freshJob(), { voice: { elevenLabsApiKey: FAKE_KEY, fetch: service.fetch } });
  const first = await preview(editor);
  await editor.change('/api/voice/send', { ...first.choice, digest: first.reply.digest });
  await finishedRun(editor);
  assert.equal((await editor.change('/api/save', saveBody(await editor.view(), { scn_02: 'Costs fall.' }))).status, 200);

  // An approval for words that are no longer the plan's.
  const old = await editor.change('/api/voice/send', { ...first.choice, digest: first.reply.digest });
  assert.deepEqual([old.status, JSON.parse(old.text).reason], [409, 'conflict']);

  const second = await preview(editor);
  assert.equal(second.reply.sceneCount, 1);
  await editor.change('/api/voice/send', { ...second.choice, digest: second.reply.digest });
  await finishedRun(editor);
  assert.deepEqual(service.requests.slice(2).map((request) => request.text), ['Costs fall.']);
});

test('an approval counts only for the plan that was previewed, also when the same words would be sent', async (t) => {
  const folder = await freshJob();
  const service = fakeElevenLabs(goodReply);
  const editor = await openEditor(t, folder, { voice: { elevenLabsApiKey: FAKE_KEY, fetch: service.fetch } });
  const { choice, reply } = await preview(editor);
  // Another length: the digest of what would be sent stays the same.
  const path = join(folder, 'plan.json');
  const plan = JSON.parse(await readFile(path, 'utf8'));
  plan.scenes[0].duration += 1;
  await writeFile(path, JSON.stringify(plan));
  const { fingerprint } = await editor.view();
  assert.notEqual(fingerprint, choice.base_fingerprint);

  for (const [base_fingerprint, status] of [[choice.base_fingerprint, 409], [fingerprint, 422]] as const) {
    const refused = await editor.change('/api/voice/send', { ...choice, base_fingerprint, digest: reply.digest });
    assert.equal(refused.status, status, refused.text);
  }
  assert.equal(service.requests.length, 0);
});

test('without a key nothing is sent, and the key is in no answer, file or line', async (t) => {
  const folder = await freshJob();
  const service = fakeElevenLabs(goodReply);
  const keyless = await openEditor(t, folder, { voice: { fetch: service.fetch } });
  assert.equal((await keyless.view()).voice.hasKey, false);
  const { choice, reply } = await preview(keyless);
  await keyless.change('/api/voice/send', { ...choice, digest: reply.digest });
  assert.deepEqual((await finishedRun(keyless)).lines, ['ELEVENLABS_API_KEY is not set. Nothing was sent.']);
  assert.equal(service.requests.length, 0);

  const editor = await openEditor(t, folder, { voice: { elevenLabsApiKey: FAKE_KEY, fetch: service.fetch } });
  const shown = await preview(editor);
  await editor.change('/api/voice/send', { ...shown.choice, digest: shown.reply.digest });
  const run = await finishedRun(editor);
  assert.equal(service.requests.length, 2);
  const answers = await Promise.all(['/', '/api/script', '/api/voice/run'].map((path) => editor.send('GET', path)));
  const everything = [JSON.stringify([answers, run, shown.reply]), editor.terminal(), await everyText(folder)].join('\n');
  assert.ok(!everything.includes(FAKE_KEY));
});

test('a scene that may already have been billed is named before it is paid for again', async (t) => {
  const service = fakeElevenLabs(() => Promise.reject(new Error('the connection broke')));
  const editor = await openEditor(t, await freshJob(), { voice: { elevenLabsApiKey: FAKE_KEY, fetch: service.fetch } });
  const { choice, reply } = await preview(editor);
  await editor.change('/api/voice/send', { ...choice, digest: reply.digest });
  assert.equal((await finishedRun(editor)).succeeded, false);
  const again = (await preview(editor)).reply;
  assert.ok(again.lines.some((line: string) => line.startsWith('Warning: scene 1 was sent before without its audio being saved, so it may already have been billed.')), again.lines.join('\n'));
  assert.notEqual(again.digest, reply.digest);
});

test('while audio is made, nothing else is changed, and Ctrl-C waits for the record', async (t) => {
  const folder = await freshJob();
  const service = fakeElevenLabs(neverAnswers);
  const editor = await openEditor(t, folder, { voice: { elevenLabsApiKey: FAKE_KEY, fetch: service.fetch, lastReplyWaitMs: 50 } });
  const view = await editor.view();
  const { choice, reply } = await preview(editor);
  assert.equal((await editor.change('/api/voice/send', { ...choice, digest: reply.digest })).status, 200);
  const save = await editor.change('/api/save', saveBody(view, { scn_01: 'Other words.' }));
  assert.deepEqual([save.status, JSON.parse(save.text).reason], [409, 'busy']);
  while (service.requests.length === 0) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(await editor.server.close('SIGINT'), 130);
  assert.equal(service.requests.length, 1);
  const cost = JSON.parse(await readFile(join(folder, 'voice-cost.json'), 'utf8'));
  assert.deepEqual([cost.outcome, cost.requests.length, cost.requests[0].outcome], ['interrupted', 1, 'uncertain']);
  assert.ok(!(await readdir(folder)).includes('voice.lock'));
});

test('Ctrl-C just after the click, before anything was sent, sends nothing', async (t) => {
  const service = fakeElevenLabs(goodReply);
  const editor = await openEditor(t, await freshJob(), { voice: { elevenLabsApiKey: FAKE_KEY, fetch: service.fetch } });
  const { choice, reply } = await preview(editor);
  assert.equal((await editor.change('/api/voice/send', { ...choice, digest: reply.digest })).status, 200);
  assert.equal(await editor.server.close('SIGINT'), 130);
  assert.equal(service.requests.length, 0);
});

test('silence is free, and the Mac voice is offered only on a Mac', async (t) => {
  const editor = await openEditor(t, await freshJob());
  const { fingerprint: base_fingerprint, voice } = await editor.view();
  assert.deepEqual(voice.freeDrivers, ['silence']);
  assert.equal((await editor.change('/api/voice/free', { base_fingerprint, driver: 'say' })).status, 422);
  assert.equal((await editor.change('/api/voice/free', { base_fingerprint, driver: 'silence' })).status, 200);
  assert.ok((await finishedRun(editor)).succeeded);
  const audio = (await editor.view()).scenes.map((scene) => scene.audio);
  // Never "matches the words": nobody speaks.
  assert.deepEqual(audio.map(({ state }) => state), ['silent', 'silent', 'no_words']);
  assert.doesNotMatch(audio[0]?.message ?? '', /speaks|matches/);
});

test('an own recording is never said to speak the words', async (t) => {
  const folder = await freshJob();
  await mkdir(join(folder, 'voice'), { recursive: true });
  for (const id of ['scn_01', 'scn_02']) {
    await writeFile(join(folder, 'voice', `${id}.mp3`), mp3);
  }
  const quiet = { stdout: { write: () => true }, stderr: { write: () => true } };
  assert.equal(await runCli(['voice', folder, '--driver', 'files'], quiet), 0);
  const editor = await openEditor(t, folder);
  const view = await editor.view();
  assert.deepEqual(view.scenes.map((scene) => scene.audio.state), ['recorded', 'recorded', 'no_words']);
  assert.match(view.scenes[0]?.audio.message ?? '', /cannot hear/);
  const saved = JSON.parse((await editor.change('/api/save', saveBody(view, { scn_01: 'Other words.' }))).text);
  assert.equal(saved.view.scenes[0].audio.state, 'outdated');
  assert.match(saved.view.scenes[0].audio.message, /recording/);
});

test('after silence, audio that was paid for comes back without being sent again', async (t) => {
  const service = fakeElevenLabs(goodReply);
  const editor = await openEditor(t, await freshJob(), { voice: { elevenLabsApiKey: FAKE_KEY, fetch: service.fetch } });
  const { choice, reply } = await preview(editor);
  await editor.change('/api/voice/send', { ...choice, digest: reply.digest });
  await finishedRun(editor);
  await editor.change('/api/voice/free', { base_fingerprint: choice.base_fingerprint, driver: 'silence' });
  await finishedRun(editor);
  assert.match((await editor.view()).scenes[0]?.audio.clip?.madeBy ?? '', /silent/);
  assert.equal((await preview(editor)).reply.kind, 'complete');
  assert.match((await editor.view()).scenes[0]?.audio.clip?.madeBy ?? '', /ElevenLabs/);
  assert.equal(service.requests.length, 2);
});

test('a voice id or model that cannot be used is refused in words', async (t) => {
  const editor = await openEditor(t, await freshJob());
  const choice = choiceFor(await editor.view());
  for (const [voice, expected] of [['', /voice id has/], ['../x', /voice id has/], ['a b', /voice id has/]] as const) {
    const refused = await editor.change('/api/voice/preview', { ...choice, voice });
    assert.equal(refused.status, 422);
    assert.match(refused.text, expected);
  }
  assert.match((await editor.change('/api/voice/preview', { ...choice, model: 'free' })).text, /No price is known/);
  // A voice id that looks like an option is still a voice id.
  assert.equal(JSON.parse((await editor.change('/api/voice/preview', { ...choice, voice: '--help' })).text).kind, 'preview');
});

test('a broken voice.json is said, and does not hide the page', async (t) => {
  const folder = await freshJob();
  await writeFile(join(folder, 'voice.json'), '{');
  const view = await (await openEditor(t, folder)).view();
  assert.match(view.voiceFileProblem ?? '', /not valid JSON/);
  assert.equal(view.scenes[0]?.audio.state, 'none');
  assert.equal(await runCli(['voice', folder, '--driver', 'silence'], { stdout: { write: () => true }, stderr: { write: () => true } }), 0);
});
