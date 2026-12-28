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
import { GitHubError } from '../../orchestrator/sources/github/github-errors.ts';
import type { ScriptServer } from '../../script-editor/server.ts';
import { NO_NETWORK } from '../../script-editor/testing/editor-client.ts';
import { createFolderProjects } from './folder-projects.ts';
import type { LinkTools, RunCommand } from './make-video.ts';
import type { MakingView, NewVideoReply, NotebookChoice } from './new-video-types.ts';
import { loadSampleBrief } from './sample-brief.ts';
import { startWebApp } from './web-app.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-new-video-'));
after(() => rm(scratch, { recursive: true, force: true }));
const sample = await loadSampleBrief();
const quiet = { stdout: { write: () => true }, stderr: { write: () => true } };
const WORDS = { title: 'Mine', fileName: 'a.json' as string | null, link: null as string | null, wholeFolder: false };

interface TestApp {
  root: string;
  server: ScriptServer;
  headers: Record<string, string>;
  send(words: object | null, bytes?: Uint8Array | null, changed?: Record<string, string>): Promise<{ status: number; text: string }>;
  askAboutLink(link: unknown, changed?: Record<string, string>): Promise<{ status: number; text: string }>;
  view(): Promise<MakingView | NotebookChoice>;
  // Waits until nothing is made any more.
  ended(): Promise<MakingView | NotebookChoice>;
}

async function openApp(t: TestContext, runCommand: RunCommand = (argv, io) => runCli(argv, io), links: LinkTools = { fetch: NO_NETWORK }): Promise<TestApp> {
  const root = join(await mkdtemp(join(scratch, 'home-')), 'briefrender-videos');
  const store = await createFolderProjects(root, { mayBeMissing: true });
  const started = await startWebApp({ store, runCommand, port: 0, links, story: { env: {}, fetch: NO_NETWORK }, voice: { elevenLabsApiKey: undefined, fetch: NO_NETWORK }, terminal: quiet, hasSay: false });
  assert.ok(started.status === 'listening', JSON.stringify(started));
  const { server } = started;
  t.after(() => server.close('SIGTERM'));
  const { origin } = new URL(server.address);
  const page = await (await fetch(`${origin}/new`)).text();
  const token = /name="script-token" content="([0-9a-f]{64})"/.exec(page)?.[1] ?? assert.fail(page);
  const headers = { origin, 'x-script-token': token, 'content-type': 'application/octet-stream' };
  async function view(): Promise<MakingView | NotebookChoice> {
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
    async askAboutLink(link, changed = {}) {
      const asked = { method: 'POST', headers: { ...headers, 'content-type': 'application/json', ...changed }, body: JSON.stringify({ link }) };
      const response = await fetch(`${origin}/api/new-video/link`, asked);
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
  for (const [fileName, bytes, reason] of [['a.json', '{', /not valid JSON/], ['a.pptx', 'PK\u0003\u0004broken', /damaged/], ['a.pdf', 'text', /damaged/], ['a.xlsx', 'PK\u0003\u0004', /Spreadsheets cannot be read/], ['a.txt', '', /nothing in that file/]] as const) {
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

// ── Links ────────────────────────────────────────────────────────────────────

test('a link is described without opening it, or refused in a sentence', async (t) => {
  const app = await openApp(t);
  const described = [
    ['github.com/a/widget', 'The GitHub repository a/widget', 'widget'],
    ['https://github.com/a/b/tree/main/my/notes', 'The folder my/notes in the GitHub repository a/b', 'b: notes'],
    ['https://github.com/a/b/blob/main/churn.ipynb', 'A notebook in the GitHub repository a/b', 'churn'],
    ['https://github.com/a/b/blob/main/README.md', 'A Markdown document in the GitHub repository a/b', 'b'],
    ['https://example.com/docs', 'The web page example.com/docs', 'Docs (example.com)'],
    ['https://www.example.com/blog/how-we-test.html', 'The web page example.com/blog/how-we-test.html', 'How we test'],
    ['https://example.com/', 'The web page example.com', 'example.com'],
  ] as const;
  for (const [link, sourceName, title] of described) {
    assert.deepEqual(JSON.parse((await app.askAboutLink(link)).text), { ok: true, sourceName, title });
  }
  for (const link of ['', 'hello', 7, 'http://localhost:3000', 'file:///etc/passwd', 'https://docs.google.com/document/d/1/edit', `https://example.com/${'я'.repeat(1_900)}`]) {
    assert.equal((await app.askAboutLink(link)).status, 422, String(link));
    // The server looks at it again when the video is made.
    if (typeof link === 'string' && link !== '' && link.length < 1_000) {
      assert.equal((await app.send({ ...WORDS, fileName: null, link }, null)).status, 422, link);
    }
  }
  assert.equal((await app.askAboutLink('https://example.com', { 'x-script-token': '' })).status, 403);
  assert.deepEqual(await app.view(), { state: 'none' });
});

test('a page behind a link becomes a draft that is listed and opens', async (t) => {
  const bytes = new TextEncoder().encode('<title>Plans</title><h1>Plans</h1><p>We sell two plans.</p>');
  const app = await openApp(t, undefined, { fetch: NO_NETWORK, safeFetch: async (url) => ({ url: url.href, bytes, contentType: 'text/html' }) });
  assert.equal((await app.send({ ...WORDS, fileName: null, link: 'https://example.com/plans' }, null)).status, 202);
  const made = await app.ended();
  assert.ok(made.state === 'ready' && made.made === 'draft', JSON.stringify(made));
  assert.equal(made.sourceName, 'The web page example.com/plans');
  const story = await fetch(new URL(`/projects/${made.projectId}/`, app.server.address));
  assert.deepEqual([story.status, new URL(story.url).pathname], [200, `/projects/${made.projectId}/story`]);
});

test('a folder of notebooks asks which, keeps nothing, and is forgotten with the next source', async (t) => {
  const github = (async () => Response.json([{ name: 'one.ipynb', type: 'file' }, { name: 'two.ipynb', type: 'file' }])) as unknown as typeof fetch;
  const app = await openApp(t, undefined, { fetch: github });
  await app.send({ ...WORDS, fileName: null, link: 'https://github.com/a/b/tree/main/notes' }, null);
  const choice = await app.ended();
  assert.ok(choice.state === 'choose');
  assert.equal(choice.link, 'https://github.com/a/b/tree/main/notes');
  assert.deepEqual(choice.notebooks.map(({ name }) => name), ['one.ipynb', 'two.ipynb']);
  assert.deepEqual(await readdir(app.root), []);
  const forget = (headers: Record<string, string>) => fetch(new URL('/api/new-video/forget-choice', app.server.address), { method: 'POST', headers: { ...app.headers, 'content-type': 'application/json', ...headers }, body: '{}' });
  assert.equal((await forget({ 'x-script-token': '' })).status, 403);
  assert.equal((await app.view()).state, 'choose');
  assert.equal((await forget({})).status, 200);
  assert.deepEqual(await app.view(), { state: 'none' });
  await app.send(WORDS);
  assert.equal((await app.ended()).state, 'ready');
});

test('the whole folder can be used instead of one notebook', async (t) => {
  const asked: string[] = [];
  const readRepository: LinkTools['readRepository'] = async ({ path }) => {
    asked.push(String(path));
    throw new GitHubError('nothing_explains', 'x');
  };
  const app = await openApp(t, undefined, { fetch: NO_NETWORK, readRepository });
  await app.send({ ...WORDS, fileName: null, link: 'https://github.com/a/b/tree/main/notes', wholeFolder: true }, null);
  const ended = await app.ended();
  assert.ok(ended.state === 'failed');
  assert.match(ended.messages.join(), /Nothing in that repository says what it is/);
  assert.deepEqual(asked, ['notes']);
});

test('Ctrl-C stops a link that is being opened', async (t) => {
  const waiting: LinkTools['safeFetch'] = (_url, options) => new Promise((_resolve, reject) => {
    const stop = () => reject(new Error('stopped'));
    options?.signal?.addEventListener('abort', stop);
    if (options?.signal?.aborted) stop();
  });
  const app = await openApp(t, undefined, { fetch: NO_NETWORK, safeFetch: waiting });
  await app.send({ ...WORDS, fileName: null, link: 'https://example.com/plans' }, null);
  assert.equal(await app.server.close('SIGINT'), 0);
  assert.deepEqual(await readdir(app.root), []);
});

// ── What is refused ──────────────────────────────────────────────────────────

test('bad words are refused before anything is made', async (t) => {
  const app = await openApp(t);
  for (const words of [null, {}, { ...WORDS, title: ' ' }, { ...WORDS, title: 'x'.repeat(81) }, { ...WORDS, outcome: 'x' }, { ...WORDS, more: 1 }, { ...WORDS, link: 'https://example.com' }]) {
    assert.equal((await app.send(words)).status, 400, JSON.stringify(words));
  }
  assert.equal((await app.send(WORDS, sample.bytes, { 'x-new-video': '%' })).status, 400);
  assert.deepEqual(await app.view(), { state: 'none' });
});

test('a file that is too large is refused, also when the request does not say its size', async (t) => {
  const app = await openApp(t);
  assert.match((await app.send(WORDS, Buffer.alloc(1_000_001, '{'))).text, /a file of this kind may have up to 1 MB/);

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

test('with isolation a file is opened only in the container', async (t) => {
  const app = await openApp(t, undefined, { fetch: NO_NETWORK, isolation: { docker: join(scratch, 'no-such-docker') } });
  const page = Buffer.from('<title>Plans</title><p>Two plans.</p>');
  assert.equal((await app.send({ ...WORDS, fileName: 'plans.html' }, page)).status, 202);
  const ended = await app.ended();
  assert.match(JSON.stringify(ended), /Files are opened only in a sealed container here/);
  assert.deepEqual(await readdir(app.root), []);
});

test('a zip is left to the container whatever its name says', async (t) => {
  const app = await openApp(t, undefined, { fetch: NO_NETWORK, isolation: { docker: join(scratch, 'no-such-docker') } });
  // Looking into this one would fail, and its name would then make it a brief.
  const brokenZip = Buffer.from('PK\u0003\u0004 and nothing that belongs in a zip', 'latin1');
  assert.equal((await app.send({ ...WORDS, fileName: 'brief.json' }, brokenZip)).status, 202);
  assert.match(JSON.stringify(await app.ended()), /Files are opened only in a sealed container here/);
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

