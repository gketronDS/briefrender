// Making a video through the web app, as the page asks for it.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { access, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { Agent, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { TestContext } from 'node:test';
import { runCli } from '../../cli/src/cli.ts';
import { fixtureDeckPath } from '../../media-executor/src/testing/fixture-decks.ts';
import type { ScriptServer } from '../../script-editor/server.ts';
import { NO_NETWORK } from '../../script-editor/testing/editor-client.ts';
import { createFolderProjects } from './folder-projects.ts';
import type { RunCommand } from './make-video.ts';
import type { MakingView, NewVideoReply } from './new-video-types.ts';
import { loadSampleBrief } from './sample-brief.ts';
import { startWebApp } from './web-app.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-new-video-'));
after(() => rm(scratch, { recursive: true, force: true }));
const sample = await loadSampleBrief();
const quiet = { stdout: { write: () => true }, stderr: { write: () => true } };
const WORDS = { title: 'Mine', fileName: 'a.json' as string | null };

interface TestApp {
  root: string;
  server: ScriptServer;
  headers: Record<string, string>;
  send(words: object | null, bytes?: Uint8Array | null, changed?: Record<string, string>): Promise<{ status: number; text: string }>;
  view(): Promise<MakingView>;
  // Waits until nothing is made any more.
  ended(): Promise<MakingView>;
}

async function openApp(t: TestContext, runCommand: RunCommand = (argv, io) => runCli(argv, io)): Promise<TestApp> {
  const root = join(await mkdtemp(join(scratch, 'home-')), 'briefrender-videos');
  const store = await createFolderProjects(root, { mayBeMissing: true });
  const started = await startWebApp({ store, runCommand, port: 0, story: { env: {}, fetch: NO_NETWORK }, voice: { elevenLabsApiKey: undefined, fetch: NO_NETWORK }, terminal: quiet, hasSay: false });
  assert.ok(started.status === 'listening', JSON.stringify(started));
  const { server } = started;
  t.after(() => server.close('SIGTERM'));
  const { origin } = new URL(server.address);
  const page = await (await fetch(`${origin}/new`)).text();
  const token = /name="script-token" content="([0-9a-f]{64})"/.exec(page)?.[1] ?? assert.fail(page);
  const headers = { origin, 'x-script-token': token, 'content-type': 'application/octet-stream' };
  async function view(): Promise<MakingView> {
    const reply = (await (await fetch(`${origin}/api/new-video`)).json()) as NewVideoReply;
    return reply.ok ? reply.making : assert.fail(reply.messages.join());
  }
  return {
    root,
    server,
    headers,
    view,
    async send(words, bytes = sample.bytes, changed = {}) {
      const withWords: Record<string, string> = words === null ? {} : { 'x-new-video': encodeURIComponent(JSON.stringify(words)) };
      const response = await fetch(`${origin}/api/new-video`, { method: 'POST', headers: { ...headers, ...withWords, ...changed }, body: bytes === null ? null : Buffer.from(bytes) });
      return { status: response.status, text: await response.text() };
    },
    async ended() {
      for (;;) {
        const making = await view();
        if (making.state !== 'running') return making;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
  };
}

// Holds each command until it is let go.
function heldCommands(): { runCommand: RunCommand; letGo: () => void; hasBegun: Promise<void> } {
  let letGo = () => {};
  const held = new Promise<void>((resolve) => (letGo = resolve));
  let begin = () => {};
  const hasBegun = new Promise<void>((resolve) => (begin = resolve));
  const runCommand: RunCommand = async (argv, io) => {
    begin();
    await held;
    return runCli(argv, io);
  };
  return { runCommand, letGo, hasBegun };
}

// ── What is made ─────────────────────────────────────────────────────────────

test('a brief and the sample become a video that opens, a PowerPoint a draft; the folder is made for them', async (t) => {
  const app = await openApp(t);
  assert.deepEqual(await app.view(), { state: 'none' });
  await assert.rejects(access(app.root), /ENOENT/);
  const deck = await readFile(fixtureDeckPath('basic-shapes'));
  const wanted = [[WORDS, sample.bytes, 'Mine'], [{ ...WORDS, fileName: 'wrong name.json' }, deck, 'Mine 2'], [{ ...WORDS, title: '../out', fileName: null }, null, 'out']] as const;
  for (const [words, bytes, title] of wanted) {
    const answer = await app.send(words, bytes);
    assert.equal(answer.status, 202, answer.text);
    const made = await app.ended();
    assert.ok(made.state === 'ready', JSON.stringify(made));
    assert.equal(made.title, title);
    assert.equal(made.made, bytes === deck ? 'draft' : 'video');
    if (made.made === 'draft') {
      assert.ok(!(await readdir(join(app.root, title))).includes('plan.json'));
      continue;
    }
    assert.ok(made.sceneTitles.length >= 3);
    assert.equal((await fetch(new URL(`/projects/${made.projectId}/`, app.server.address))).status, 200);
  }
  assert.deepEqual((await readdir(app.root)).sort(), ['Mine', 'Mine 2', 'out']);
});

test('a broken file says why, and leaves nothing behind', async (t) => {
  const app = await openApp(t);
  for (const [fileName, bytes, reason] of [['a.json', '{', /not valid JSON/], ['a.pptx', 'PK\u0003\u0004broken', /Cannot read deck/]] as const) {
    assert.equal((await app.send({ ...WORDS, fileName }, Buffer.from(bytes))).status, 202);
    const failed = await app.ended();
    assert.ok(failed.state === 'failed');
    assert.deepEqual([failed.step, failed.title, failed.sourceName], ['source', 'Mine', fileName]);
    assert.match(failed.messages.join(' '), reason);
    assert.ok(!failed.messages.join(' ').includes(scratch));
    assert.deepEqual(await readdir(app.root), []);
  }
});

test('a failure in this program says so, and the next video can be made', async (t) => {
  let isBroken = true;
  const app = await openApp(t, async (argv, io) => {
    if (isBroken && argv[0] === 'plan') throw new Error('a mistake');
    return runCli(argv, io);
  });
  await app.send(WORDS);
  const failed = await app.ended();
  assert.ok(failed.state === 'failed' && failed.step === 'scenes');
  assert.match(failed.messages.join(), /error in this program/);
  isBroken = false;
  await app.send(WORDS);
  assert.equal((await app.ended()).state, 'ready');
  assert.deepEqual(await readdir(app.root), ['Mine']);
});

// ── What is refused ──────────────────────────────────────────────────────────

test('another kind of file and bad words are refused before anything is made', async (t) => {
  const app = await openApp(t);
  for (const [fileName, bytes] of [['a.pdf', '%PDF-1.7'], ['a.pptx', 'text'], ['a.json', '{"nbformat":4,"cells":[]}'], ['a.docx', 'PK\u0003\u0004'], ['a.txt', '']] as const) {
    const answer = await app.send({ ...WORDS, fileName }, Buffer.from(bytes));
    assert.equal(answer.status, 422, fileName);
    assert.match(answer.text, /not a PowerPoint \(\.pptx\) or a brief \(\.json\)/);
  }
  for (const words of [null, {}, { ...WORDS, title: ' ' }, { ...WORDS, title: 'x'.repeat(81) }, { ...WORDS, outcome: 'x' }, { ...WORDS, more: 1 }]) {
    assert.equal((await app.send(words)).status, 400, JSON.stringify(words));
  }
  assert.equal((await app.send(WORDS, sample.bytes, { 'x-new-video': '%' })).status, 400);
  assert.deepEqual(await app.view(), { state: 'none' });
});

test('a file that is too large is refused, also when the request does not say its size', async (t) => {
  const app = await openApp(t);
  assert.match((await app.send(WORDS, Buffer.alloc(1_000_001, '{'))).text, /a brief may have up to 1 MB/);

  const headers = { ...app.headers, 'x-new-video': encodeURIComponent(JSON.stringify(WORDS)) };
  // As a browser: it keeps the connection, and reads the answer when all is sent.
  const agent = new Agent({ keepAlive: true });
  t.after(() => agent.destroy());
  const request = httpRequest(new URL('/api/new-video', app.server.address), { method: 'POST', headers, agent });
  const answered = once(request, 'response');
  const tenMegabytes = Buffer.alloc(10_000_000, ' ');
  for (let count = 0; count < 11; count += 1) {
    if (!request.write(tenMegabytes)) await once(request, 'drain');
  }
  request.end();
  const [response] = await answered;
  response.resume();
  assert.equal(response.statusCode, 413);
  assert.equal((await app.send(WORDS)).status, 202);
});

test('a request from elsewhere is refused and nothing is made', async (t) => {
  const app = await openApp(t);
  const refused = [[{ origin: 'http://evil.example' }, 403], [{ 'x-script-token': '0'.repeat(64) }, 403], [{ 'x-script-token': '' }, 403], [{ 'content-type': 'text/plain' }, 415], [{ 'content-type': 'application/json' }, 415]] as const;
  for (const [changed, status] of refused) {
    assert.equal((await app.send(WORDS, sample.bytes, changed as Record<string, string>)).status, status, JSON.stringify(changed));
  }
  for (const [method, path] of [['POST', '/api/new-video'], ['GET', '/api/new-video'], ['GET', '/new']] as const) {
    const request = httpRequest(new URL(path, app.server.address), { method, headers: { ...app.headers, host: 'evil.example' }, agent: false });
    const [response] = await once(request.end(), 'response');
    response.resume();
    assert.equal(response.statusCode, 403, path);
  }
  assert.deepEqual(await app.view(), { state: 'none' });
});

test('one video is made at a time, and a second request says so', async (t) => {
  const { runCommand, letGo, hasBegun } = heldCommands();
  const app = await openApp(t, runCommand);
  const answers = await Promise.all([app.send(WORDS), app.send({ ...WORDS, title: 'Other' })]);
  assert.deepEqual(answers.map(({ status }) => status).sort(), [202, 409]);
  await hasBegun;
  const running = await app.view();
  assert.ok(running.state === 'running' && running.step === 'source');
  assert.match((await app.send(WORDS)).text, /Another video is being made/);
  letGo();
  await app.ended();
  assert.equal((await readdir(app.root)).length, 1);
});

// ── Ending ───────────────────────────────────────────────────────────────────

test('Ctrl-C waits for the video that is being made', async (t) => {
  const { runCommand, letGo, hasBegun } = heldCommands();
  const app = await openApp(t, runCommand);
  assert.equal((await app.send(WORDS)).status, 202);
  await hasBegun;
  let hasClosed = false;
  const closing = app.server.close('SIGINT').then((exitCode) => ((hasClosed = true), exitCode));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(hasClosed, false);
  letGo();
  assert.equal(await closing, 0);
  assert.deepEqual(await readdir(app.root), ['Mine']);
  assert.ok((await readdir(join(app.root, 'Mine'))).includes('plan.json'));
});

