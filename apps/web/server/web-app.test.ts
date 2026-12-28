// The web app's server: the list, one editor for each video, and that no video reaches another.
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { TestContext } from 'node:test';
import ts from 'typescript';
import type { VoiceEnvironment } from '../../cli/src/voice-elevenlabs.ts';
import { runCli } from '../../cli/src/cli.ts';
import { rememberDraft } from '../../cli/src/draft-record.ts';
import type { OutcomeTracking } from '../../cli/src/outcome-recording.ts';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { FAKE_KEY, fakeElevenLabs, neverAnswers, speechReply, toneMp3 } from '../../media-executor/src/testing/fake-elevenlabs.ts';
import { runTestFfmpeg } from '../../media-executor/src/testing/audio.ts';
import { writeCameraRecording } from '../../media-executor/src/testing/camera-recording.ts';
import { writeMarkerJob } from '../../media-executor/src/testing/marker-job.ts';
import { MemoryTraceExporter } from '../../orchestrator/gateway/testing/memory-trace-exporter.ts';
import { loadPageFiles } from '../../script-editor/page-files.ts';
import type { ScriptServer } from '../../script-editor/server.ts';
import { connectEditor, NO_NETWORK, saveBody } from '../../script-editor/testing/editor-client.ts';
import type { EditorClient } from '../../script-editor/testing/editor-client.ts';
import { MAX_CLIP_BYTES } from '../../media-executor/src/voice/voice-file.ts';
import { MAX_REQUEST_BYTES } from '../../script-editor/request-guard.ts';
import { createFolderProjects } from './folder-projects.ts';
import { loadListPageFiles, loadNewVideoPage, loadStoryPage } from './list-page-files.ts';
import type { ProjectListReply } from './list-types.ts';
import type { ProjectStore } from './project-store.ts';
import { startWebApp } from './web-app.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-web-app-'));
after(() => rm(scratch, { recursive: true, force: true }));
const markerJob = join(scratch, 'marker');
await writeMarkerJob(markerJob);
const quiet = { stdout: { write: () => true }, stderr: { write: () => true } };
assert.equal(await runCli(['voice', markerJob, '--driver', 'silence'], quiet), 0);

interface TestApp {
  root: string;
  // Where recordings lie until they are takes.
  uploadsFolder: string;
  server: ScriptServer;
  // What the server wrote to the terminal so far.
  terminal(): string;
  list(): Promise<ProjectListReply>;
  // What stands before every address of this video.
  prefixOf(title: string): Promise<string>;
  open(title: string): Promise<EditorClient>;
  get(path: string, headers?: Record<string, string>): Promise<Response>;
}

let appCount = 0;
async function openApp(t: TestContext, names: string[], voice: Partial<VoiceEnvironment> = {}, tracking?: OutcomeTracking): Promise<TestApp> {
  appCount += 1;
  const root = join(scratch, `videos-${appCount}`);
  const uploadsFolder = join(scratch, `uploads-${appCount}`);
  await mkdir(root);
  await mkdir(uploadsFolder);
  for (const name of names) {
    await cp(markerJob, join(root, name), { recursive: true });
  }
  let printed = '';
  const stream = { write: (text: string) => (printed += text) };
  const started = await startWebApp({
    store: await createFolderProjects(root),
    runCommand: runCli,
    port: 0,
    links: { fetch: NO_NETWORK }, story: { env: {}, fetch: NO_NETWORK }, voice: { elevenLabsApiKey: undefined, fetch: NO_NETWORK, ...voice },
    tracking,
    terminal: { stdout: stream, stderr: stream },
    hasSay: false,
    uploadsFolder,
  });
  assert.ok(started.status === 'listening', JSON.stringify(started));
  const { server } = started;
  t.after(() => server.close('SIGTERM'));
  const get = (path: string, headers = {}) => fetch(new URL(path, server.address), { headers });
  const list = async () => (await (await get('/api/projects')).json()) as ProjectListReply;
  async function prefixOf(title: string): Promise<string> {
    const reply = await list();
    const project = reply.ok ? reply.projects.find((one) => one.title === title) : undefined;
    return `/projects/${project?.id ?? assert.fail(`${title} is not listed`)}`;
  }
  return { root, uploadsFolder, server, terminal: () => printed, list, prefixOf, open: async (title) => connectEditor(server, await prefixOf(title), () => ''), get };
}

// ── The list ─────────────────────────────────────────────────────────────────

test('the list has every video', async (t) => {
  const app = await openApp(t, ['one']);
  const reply = await app.list();
  assert.ok(reply.ok);
  assert.deepEqual(reply.projects.map(({ title, sceneCount }) => [title, sceneCount]), [['one', 3]]);
  assert.ok(!JSON.stringify(reply).includes(scratch));

  await rm(app.root, { recursive: true });
  const refused = await app.get('/api/projects');
  assert.equal(refused.status, 422);
  assert.match(await refused.text(), /Cannot read the videos folder/);
});

test('every script of the pages finds what it imports, and the pages run nothing inline', async () => {
  const files = new Map([...(await loadPageFiles()), ...(await loadListPageFiles())]);
  const pending = ['/app/main.ts', '/app/new-video.ts', '/app/story.ts'];
  for (const address of pending) {
    const source = String(files.get(address)?.content ?? assert.fail(`${address} is not served`));
    assert.doesNotMatch(source, /innerHTML|insertAdjacentHTML/);
    const imported = ts.preProcessFile(source).importedFiles.map(({ fileName }) => new URL(fileName, `http://app${address}`).pathname);
    pending.push(...imported.filter((path) => !pending.includes(path)));
  }
  assert.equal(pending.length, 20);
  const html = `${String(files.get('/')?.content)}${String((await loadNewVideoPage('token')).content)}${String((await loadStoryPage())('token', '/projects/1f').content)}`;
  assert.ok(!html.includes('{{'));
  assert.doesNotMatch(html, /<script(?![^>]*\ssrc="\/)|<style|\sstyle=|\son\w+=|(src|href)="(?!\/)/);
  const addresses = `${html.replaceAll('href="/new"', '')}${String(files.get('/app/app.css')?.content)}`.matchAll(/(?:src|href)="(\/[^"]+)"|url\('([^']+)'\)/g);
  for (const [, inHtml, inStyle] of addresses) {
    assert.ok(files.has(inHtml ?? inStyle ?? ''), inHtml ?? inStyle);
  }
});

// ── One video ────────────────────────────────────────────────────────────────

test('a video is read, saved, checked, played and heard under its own address', async (t) => {
  const app = await openApp(t, ['one']);
  const prefix = await app.prefixOf('one');
  const page = await (await app.get(`${prefix}/`)).text();
  assert.ok(page.includes(`<meta name="script-prefix" content="${prefix}">`));
  assert.ok(page.includes('<a class="button" href="/">All projects</a>'));
  assert.ok(page.includes('<a class="button" href="/new">New video</a>'));

  const editor = await app.open('one');
  const view = await editor.view();
  const [scene] = view.scenes;
  assert.ok(scene?.slide.kind === 'picture');
  const player = (await (await app.get(`${prefix}/api/player`)).json()) as any;
  assert.equal(player.ok, true);
  const urls = [scene.slide.url, scene.audio.clip?.url ?? '', ...player.video.pictures.map((file: any) => file.url), ...player.video.clips.map((file: any) => file.url)];
  assert.ok(urls.length >= 4);
  for (const url of urls) {
    assert.ok(url.startsWith(`${prefix}/files/`), url);
    assert.equal((await app.get(url)).status, 200, url);
  }
  assert.equal((await app.get(scene.audio.clip?.url ?? '', { range: 'bytes=0-3' })).status, 206);
  for (const { url } of player.video.fonts) {
    assert.ok(url.startsWith('/fonts/'), url);
    assert.equal((await app.get(url)).status, 200, url);
  }

  assert.equal((await editor.change('/api/check', { base_fingerprint: view.fingerprint })).status, 200);
  const checked = await editor.view();
  assert.equal((await editor.change('/api/save', saveBody(checked, { scn_01: 'Mine.' }))).status, 200);
  const plan = JSON.parse(await readFile(join(app.root, 'one', 'plan.json'), 'utf8'));
  assert.equal(plan.scenes[0].narration.text, 'Mine.');

  // From before that save.
  const stale = await editor.change('/api/save', saveBody(checked, { scn_01: 'Late.' }));
  assert.deepEqual([stale.status, JSON.parse(stale.text).reason], [409, 'conflict']);
});

test('two open videos do not mix: words, tokens, files and work are each their own', async (t) => {
  const app = await openApp(t, ['one', 'two']);
  const [one, two] = [await app.open('one'), await app.open('two')];
  const [onePrefix, twoPrefix] = [await app.prefixOf('one'), await app.prefixOf('two')];
  assert.notEqual(one.token, two.token);
  // The same page opened again is the same editor.
  assert.equal((await app.open('one')).token, one.token);

  const body = JSON.stringify(saveBody(await two.view(), { scn_01: 'Mixed.' }));
  const headers = { origin: one.origin, 'x-script-token': one.token, 'content-type': 'application/json' };
  assert.equal((await one.send('POST', `${twoPrefix}/api/save`, headers, body)).status, 403);

  const saves = await Promise.all([one.view(), two.view()].map(async (view, index) => {
    const editor = [one, two][index] as EditorClient;
    return editor.change('/api/save', saveBody(await view, { scn_01: `Words of ${index}.` }));
  }));
  assert.deepEqual(saves.map(({ status }) => status), [200, 200]);
  assert.deepEqual([(await one.view()).scenes[0]?.narration, (await two.view()).scenes[0]?.narration], ['Words of 0.', 'Words of 1.']);

  // The address of a clip holds the digest from voice.json. Another one there, so that the two videos
  // have different addresses for the same scene.
  await writeFile(join(app.root, 'two', 'voice.json'), (await readFile(join(app.root, 'two', 'voice.json'), 'utf8')).replaceAll(/"sha256": "\w{4}/g, '"sha256": "0000'));
  const onlyTwo = (await two.view()).scenes[0]?.audio.clip?.url ?? assert.fail('no clip');
  assert.equal((await app.get(onlyTwo)).status, 200);
  assert.equal((await app.get(onlyTwo.replace(twoPrefix, onePrefix))).status, 404);
  assert.equal((await app.get(onlyTwo.replace(twoPrefix, ''))).status, 404);
});

// ── Recording ────────────────────────────────────────────────────────────────

async function makeRecording(): Promise<Buffer> {
  const path = join(scratch, 'recording.webm');
  await runTestFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'libopus', '-live', '1', `file:${path}`]);
  return readFile(path);
}

test('the page of a video may use the microphone and the camera, and gets what it needs to record', async (t) => {
  const app = await openApp(t, ['one']);
  const page = await app.get(`${await app.prefixOf('one')}/`);
  assert.match(page.headers.get('permissions-policy') ?? '', /^microphone=\(self\), camera=\(self\)/);
  const html = await page.text();
  assert.ok(html.includes('href="/page/recording/recording.css"'));
  for (const address of ['/page/recording/recording.css', '/page/recording/teleprompter.ts', '/page/recording/voice-recorder.ts', '/page/recording/face-preview.ts']) {
    assert.equal((await app.get(address)).status, 200, address);
  }
});

test('a take lands in the video it was recorded for, and is used, heard and taken off there', async (t) => {
  const app = await openApp(t, ['one', 'two']);
  const [one, two] = [await app.open('one'), await app.open('two')];
  const recording = await makeRecording();
  const twoPrefix = await app.prefixOf('two');
  const { jobId, fingerprint } = await two.view();
  assert.notEqual(jobId, (await one.view()).jobId);

  // The page of one video cannot reach the other, not even with the other's secret.
  assert.equal((await two.record('scn_01', recording, { 'x-script-token': one.token })).status, 403);
  assert.equal((await one.record('scn_01', recording, { 'x-script-job': jobId })).status, 422);
  assert.equal((await two.record('scn_01', recording, { 'x-script-job': jobId })).status, 200);
  assert.ok((await readdir(join(app.root, 'two'))).includes('takes.json'));
  assert.ok(!(await readdir(join(app.root, 'one'))).includes('takes.json'));

  const choice = { base_fingerprint: fingerprint, scene_id: 'scn_01' };
  assert.equal((await two.change('/api/take/use', { ...choice, take: 1, accept_other_words: false })).status, 200);
  const [scene] = (await two.view()).scenes;
  assert.deepEqual([scene?.audio.state, scene?.takes.map(({ number, inUse }) => [number, inUse])], ['recorded', [[1, true]]]);
  const url = scene?.takes[0]?.url ?? '';
  assert.ok(url.startsWith(`${twoPrefix}/files/`), url);
  assert.equal((await app.get(url)).status, 200);
  assert.deepEqual((await one.view()).scenes[0]?.takes, []);
  assert.equal((await two.change('/api/take/clear', choice)).status, 200);
  assert.equal((await two.view()).scenes[0]?.usesRecording, false);
});

const CAMERA_TYPE = { 'content-type': 'video/webm;codecs=vp8,opus' };

test('a take with a face, its corner and its size belong to one video', async (t) => {
  const app = await openApp(t, ['one', 'two']);
  const two = await app.open('two');
  const twoPrefix = await app.prefixOf('two');
  const path = join(scratch, 'camera.webm');
  await writeCameraRecording(path);
  const saved = await two.record('scn_01', await readFile(path), CAMERA_TYPE);
  assert.equal(saved.status, 200, saved.text);

  const { fingerprint } = await two.view();
  const choice = { base_fingerprint: fingerprint, scene_id: 'scn_01', take: 1, accept_other_words: false, show_face: true };
  assert.equal((await two.change('/api/take/use', choice)).status, 200);
  assert.equal((await two.change('/api/presenter', { base_fingerprint: fingerprint, corner: 'top_left', size: 'large' })).status, 200);
  const { presenter, scenes: [scene] } = await two.view();
  assert.deepEqual([scene?.face, presenter.corner, presenter.size], ['shown', 'top_left', 'large']);
  assert.ok(!(await readdir(join(app.root, 'one'))).includes('presenter.json'));

  const player = (await (await app.get(`${twoPrefix}/api/player`)).json()) as any;
  const urls = [scene?.takes[0]?.video?.url ?? '', ...player.video.presenters.map((file: any) => file.url)];
  assert.equal(urls.length, 2);
  for (const url of urls) {
    assert.ok(url.startsWith(`${twoPrefix}/files/`), url);
    assert.equal((await app.get(url, { range: 'bytes=0-3' })).status, 206, url);
  }
});

test('a recording may be larger than any other request', async (t) => {
  const app = await openApp(t, ['one']);
  const editor = await app.open('one');
  // It is no sound, so it is refused, but only after all of it was read.
  const answer = await editor.record('scn_01', Buffer.alloc(MAX_REQUEST_BYTES + 1));
  assert.equal(answer.status, 422, answer.text);
  // One with a picture may be larger still.
  const tooLargeForSound = Buffer.alloc(MAX_CLIP_BYTES + 1);
  assert.equal((await editor.record('scn_01', tooLargeForSound)).status, 413);
  assert.equal((await editor.record('scn_01', tooLargeForSound, CAMERA_TYPE)).status, 422);
  assert.deepEqual(await readdir(app.uploadsFolder), []);
});

// ── Who and what is answered ─────────────────────────────────────────────────

test('another Host, Origin or token is refused at the new addresses too', async (t) => {
  const app = await openApp(t, ['one']);
  const editor = await app.open('one');
  const prefix = await app.prefixOf('one');
  for (const host of ['evil.example', `localhost:${new URL(editor.origin).port}`]) {
    for (const path of ['/', '/api/projects', '/app/main.ts', `${prefix}/`, `${prefix}/api/script`]) {
      const answer = await editor.send('GET', path, { host });
      assert.equal(answer.status, 403, `${host} ${path}`);
      assert.ok(!answer.text.includes(editor.token));
    }
  }
  const good = { origin: editor.origin, 'x-script-token': editor.token, 'content-type': 'application/json' };
  const body = JSON.stringify(saveBody(await editor.view(), { scn_01: 'Changed.' }));
  for (const [headers, status] of [[{ ...good, origin: 'http://evil.example' }, 403], [{ ...good, origin: '' }, 403], [{ ...good, 'x-script-token': '' }, 403], [{ ...good, 'content-type': 'text/plain' }, 415]] as const) {
    assert.equal((await editor.send('POST', `${prefix}/api/save`, headers, body)).status, status);
  }
  for (const path of ['/', '/api/projects', prefix, `${prefix}/`, '/nothing']) {
    const answer = await editor.send('GET', path);
    assert.ok(String(answer.headers['content-security-policy']).startsWith("default-src 'none'; script-src 'self'; "), path);
    assert.equal(answer.headers['cache-control'], 'no-store', path);
  }
});

test('an unknown address or video is 404, and one that is gone has a page with a way back', async (t) => {
  const app = await openApp(t, ['one', 'two']);
  const prefix = await app.prefixOf('one');
  const editor = await app.open('one');
  const unknown = `/projects/${'0'.repeat(32)}`;
  const encoded = prefix.replace(/.$/, (last) => `%${last.charCodeAt(0).toString(16)}`);
  const paths = [`${unknown}/`, `${unknown}/api/script`, '/projects/', '/projects//', '/projects/one/', '/projects/%2e%2e/', '/projects/%/', `${encoded}/`, `${prefix}/page/main.ts`, `${prefix}/plan.json`, `${prefix}/../../plan.json`, `${prefix}/${prefix}/`, '/app/', '/app/fonts/README.md', '/api/script', '/api/save'];
  for (const path of paths) {
    assert.equal((await editor.send('GET', path)).status, 404, path);
  }
  assert.equal((await editor.send('POST', '/api/projects')).status, 404);

  // Also when its editor is kept from an earlier visit.
  await rm(join(app.root, 'one'), { recursive: true });
  const gone = await app.get(`${prefix}/`);
  assert.equal(gone.status, 404);
  assert.match(await gone.text(), /cannot be opened[^]*href="\/"|href="\/"[^]*cannot be opened/);
});

test('the page in the place of an editor says why, as text', async (t) => {
  const names = ['broken', '<b>&"$\'{{reason}}'];
  const app = await openApp(t, names);
  await writeFile(join(app.root, 'broken', 'plan.json'), '{');
  // The editor's sentence quotes the file, so this is HTML from a file.
  const plan = JSON.parse(await readFile(join(markerJob, 'plan.json'), 'utf8'));
  await writeFile(join(app.root, names[1] ?? '', 'plan.json'), JSON.stringify({ ...plan, deck_id: '<img src=x onerror="alert(1)">$&' }));
  const pageOf = async (title: string) => {
    const page = await app.get(`${await app.prefixOf(title)}/`);
    assert.equal(page.status, 404);
    assert.match(page.headers.get('content-security-policy') ?? '', /^default-src 'none'; script-src 'self'; /);
    const text = await page.text();
    assert.ok(text.includes('<h1>This video cannot be opened</h1>'));
    assert.ok(!text.includes(scratch));
    assert.doesNotMatch(text, /says why|\{\{/);
    return text;
  };
  assert.match(await pageOf('broken'), /<p>Cannot read plan: plan\.json is not a video plan \([^<]+\)<\/p>/);
  const hostile = await pageOf(names[1] ?? '');
  assert.ok(hostile.includes('&lt;img src=x onerror='), hostile);
  assert.doesNotMatch(hostile, /<img/);

  assert.match(await (await app.get(`/projects/${'0'.repeat(32)}/`)).text(), /<p>There is no video at this address\./);
  const refused = await app.get(`${await app.prefixOf('broken')}/api/script`);
  assert.equal(refused.status, 404);
  assert.match(await refused.text(), /plan\.json is not a video plan/);
});

test('an address without its last slash leads to the one with it', async (t) => {
  const app = await openApp(t, ['one']);
  const editor = await app.open('one');
  const prefix = await app.prefixOf('one');
  const answer = await editor.send('GET', `${prefix}?from=mail`);
  assert.deepEqual([answer.status, answer.headers.location], [302, `${prefix}/`]);
  assert.match(await (await app.get(prefix)).text(), /<title>Script editor<\/title>/);
  for (const path of ['/projects', '/projects/..', '/projects/%2e%2e', '/projects/a%2Fb', '/projects/a%0d%0ab', '/projects/a:b', '/projects//evil.example']) {
    const other = await editor.send('GET', path);
    assert.deepEqual([other.status, other.headers.location], [404, undefined], path);
  }
  assert.equal((await editor.send('POST', prefix)).status, 404);
});

test('a video that could not be opened opens once it is repaired', async (t) => {
  const app = await openApp(t, ['one']);
  const prefix = await app.prefixOf('one');
  const path = join(app.root, 'one', 'plan.json');
  const plan = await readFile(path, 'utf8');
  await writeFile(path, '{');
  assert.equal((await app.get(`${prefix}/`)).status, 404);
  await writeFile(path, plan);
  assert.equal((await app.get(`${prefix}/`)).status, 200);
});

test('the store is asked for the one local person each time', async (t) => {
  const asked: unknown[][] = [];
  const store: ProjectStore = {
    list: async (...given) => (asked.push(['list', ...given]), []),
    open: async (...given) => (asked.push(['open', ...given]), { folder: markerJob, title: 'a', state: 'video' as const }),
    create: async () => assert.fail('nothing is made here'),
    change: async () => assert.fail('nothing is changed here'),
  };
  const started = await startWebApp({ store, runCommand: runCli, port: 0, links: { fetch: NO_NETWORK }, story: { env: {}, fetch: NO_NETWORK }, voice: { elevenLabsApiKey: undefined, fetch: NO_NETWORK }, terminal: quiet, hasSay: false });
  assert.ok(started.status === 'listening');
  t.after(() => started.server.close('SIGTERM'));
  await fetch(new URL('/api/projects', started.server.address));
  assert.equal((await fetch(new URL('/projects/a%20b/api/script', started.server.address))).status, 200);
  const principal = { workspaceId: 'local', actor: 'local' };
  assert.deepEqual(asked, [['list', principal], ['open', principal, 'a b']]);
});

async function startPaidRun(editor: EditorClient): Promise<void> {
  const choice = { base_fingerprint: (await editor.view()).fingerprint, voice: 'voice123', model: 'eleven_multilingual_v2' };
  const { digest } = JSON.parse((await editor.change('/api/voice/preview', choice)).text);
  assert.equal((await editor.change('/api/voice/send', { ...choice, digest })).status, 200);
}

// ── Ending ───────────────────────────────────────────────────────────────────

test('Ctrl-C stops a paid run in one of several videos and keeps its exit code and record', async (t) => {
  const service = fakeElevenLabs(neverAnswers);
  const app = await openApp(t, ['one', 'two'], { elevenLabsApiKey: FAKE_KEY, fetch: service.fetch, lastReplyWaitMs: 50 });
  const [idle, editor] = [await app.open('one'), await app.open('two')];
  await startPaidRun(editor);
  // The work of one video does not stop the other.
  assert.equal((await editor.change('/api/save', saveBody(await editor.view(), { scn_01: 'No.' }))).status, 409);
  assert.equal((await idle.change('/api/save', saveBody(await idle.view(), { scn_01: 'Yes.' }))).status, 200);
  while (service.requests.length === 0) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(await app.server.close('SIGINT'), 130);
  assert.equal(service.requests.length, 1);
  const cost = JSON.parse(await readFile(join(app.root, 'two', 'voice-cost.json'), 'utf8'));
  assert.deepEqual([cost.outcome, cost.requests[0].outcome], ['interrupted', 'uncertain']);
  await assert.rejects(idle.send('GET', '/'), /ECONNREFUSED/);
});

test('paid runs that end at the same moment are each recorded once, in the trace of their own plan run, before the app ends', async (t) => {
  const titles = ['one', 'two', 'three', 'four'];
  const mp3 = await toneMp3(2);
  // Every reply waits until all the runs wait for their last one, so that they end together.
  const answerLast: (() => void)[] = [];
  const service = fakeElevenLabs(async (request) => {
    if (request.text.startsWith('Last')) {
      await new Promise<void>((resolve) => answerLast.push(resolve));
    }
    return new Response(JSON.stringify(speechReply(request.text, mp3, 2)));
  });
  const traceExporter = new MemoryTraceExporter();
  const env = { HOME: scratch, LANGFUSE_PUBLIC_KEY: 'public-not-real', LANGFUSE_SECRET_KEY: 'secret-not-real' };
  const app = await openApp(t, titles, { elevenLabsApiKey: FAKE_KEY, fetch: service.fetch }, { env, traceExporter });

  // As after a recorded plan run: then nothing is written between the start of two recordings, which
  // is when they get in each other's way most easily.
  const traceIds = titles.map((_, index) => `${index + 1}`.repeat(32));
  const plan = parseVideoPlan(JSON.parse(await readFile(join(markerJob, 'plan.json'), 'utf8')));
  for (const [index, title] of titles.entries()) {
    const planTrace = { environment: 'paid' as const, sessionId: '6f1c1f5e-0f0e-4f53-9d0c-0b7a1f6d2c11', traceId: traceIds[index] ?? '', rootSpanId: 'b7ad6b7169203331', prompts: [] };
    await rememberDraft(join(app.root, title), plan, planTrace);
  }
  // Another number of characters in each video tells the runs apart.
  const lastWords = titles.map((_, index) => `Last${'!'.repeat(index)}`);
  for (const [index, title] of titles.entries()) {
    const editor = await app.open(title);
    assert.equal((await editor.change('/api/save', saveBody(await editor.view(), { scn_01: 'First.', scn_02: lastWords[index] ?? '' }))).status, 200);
    await startPaidRun(editor);
  }
  while (answerLast.length < titles.length) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  answerLast.forEach((answer) => answer());
  // Waits for the runs themselves, but not for their traces: close() has to do that.
  for (const title of titles) {
    const editor = await app.open(title);
    const path = `${await app.prefixOf(title)}/api/voice/run`;
    while (JSON.parse((await editor.send('GET', path)).text).state !== 'finished') {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
  assert.equal(await app.server.close('SIGINT'), 0);

  const spans = traceExporter.getFinishedSpans();
  const runs = spans.filter((span) => span.name === 'briefrender.voice');
  assert.deepEqual(runs.map((run) => run.spanContext().traceId).sort(), traceIds, app.terminal());
  for (const run of runs) {
    const { traceId, spanId } = run.spanContext();
    const requests = spans.filter((span) => span.parentSpanContext?.spanId === spanId && span.spanContext().traceId === traceId);
    const characters = requests.map((request) => JSON.parse(String(request.attributes['langfuse.observation.usage_details'])).characters);
    assert.deepEqual(characters, ['First.'.length, lastWords[traceIds.indexOf(traceId)]?.length]);
  }
  assert.equal(spans.length, titles.length * 3);
  assert.doesNotMatch(app.terminal(), /could not be|not recorded/);
});

test('ending the app cuts off a recording that is still being sent, and leaves nothing of it', { timeout: 20_000 }, async (t) => {
  const app = await openApp(t, ['one', 'two']);
  const [, editor] = [await app.open('one'), await app.open('two')];
  const headers = { origin: editor.origin, 'x-script-token': editor.token, 'content-type': 'audio/webm', 'x-take-scene': 'scn_01', 'x-take-plan': (await editor.view()).fingerprint };
  const upload = httpRequest(`${editor.origin}${await app.prefixOf('two')}/api/take`, { method: 'POST', headers, agent: false });
  // Being cut off is an error for this side, and what this test waits for.
  upload.on('error', () => undefined);
  t.signal.addEventListener('abort', () => upload.destroy());
  const closed = new Promise((resolve) => upload.on('close', resolve));
  upload.write('the beginning of a recording');
  while ((await readdir(app.uploadsFolder)).length === 0) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(await app.server.close('SIGINT'), 0);
  await closed;
  assert.deepEqual(await readdir(app.uploadsFolder), []);
  assert.ok(!(await readdir(join(app.root, 'two'))).includes('takes.json'));
});
