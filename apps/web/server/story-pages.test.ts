// The story of a project through the web app, as the page asks for it: free and paid, changed and
// approved, and that no answer that is lost or sent twice starts a second paid run.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { TestContext } from 'node:test';
import { MAX_HEADING_CHARACTERS, MAX_STATEMENT_CHARACTERS, MAX_TITLE_CHARACTERS, StoryRequestSchema } from '../../../packages/contracts/src/story.ts';
import { runCli } from '../../cli/src/cli.ts';
import { createFakeAnthropicFetch } from '../../orchestrator/gateway/testing/fake-anthropic.ts';
import { connectEditor, saveBody } from '../../script-editor/testing/editor-client.ts';
import { centsRoundedUp } from './story-step.ts';
import { STORY_LIMITS } from './story-types.ts';
import type { StoryDoneReply } from './story-types.ts';
import { FAKE_KEY, goodAnswer, openStoryApp, QUESTION, removeScratch } from './testing/story-app.ts';
import type { StoryApp } from './testing/story-app.ts';

after(removeScratch);
const DONE = { ok: true };

function reasonOf(reply: StoryDoneReply): string {
  return reply.ok ? 'ok' : reply.reason;
}

async function proposeFree(app: StoryApp, replace = false): Promise<void> {
  const { turn } = await app.price();
  assert.deepEqual(await app.post('propose', { ...QUESTION, turn, digest: null, replace }), DONE);
  assert.equal((await app.settled()).run.state, 'ended');
}

// A fetch whose answers wait until they are let go, or fail when the run is stopped.
function heldAnswers() {
  const fake = createFakeAnthropicFetch(goodAnswer);
  let letGo = () => {};
  const held = new Promise<void>((resolve) => (letGo = resolve));
  const heldFetch = (async (...given: Parameters<typeof fetch>) => {
    const answer = await fake.fetch(...given);
    await held;
    return answer;
  }) as typeof fetch;
  return { fetch: heldFetch, requests: fake.requests, letGo };
}

async function untilSent(requests: unknown[]): Promise<void> {
  while (requests.length === 0) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

// ── The whole way ────────────────────────────────────────────────────────────

test('a draft leads to its story: free, changed, approved, and then a video that opens', async (t) => {
  const app = await openStoryApp(t);
  const opened = await fetch(`${app.origin}${app.prefix}/`);
  assert.equal(new URL(opened.url).pathname, `${app.prefix}/story`);
  const first = await app.page();
  assert.deepEqual([first.title, first.run.state, first.making.state], ['Charts', 'none', 'none']);
  assert.match(first.noPaidReason ?? '', /ANTHROPIC_API_KEY/);
  assert.deepEqual(first.files, { sourceName: 'charts.pptx', sourceProblem: null, story: null, storyProblem: null, video: 'none', canKeepSlides: true, slideWord: 'slides', slidesHavePictures: false, hasVoice: false, words: null });

  await proposeFree(app);
  const story = await app.story();
  assert.deepEqual([story.isCopied, story.isApproved, story.question, story.points.length], [true, false, QUESTION, 6]);
  assert.deepEqual(story.points[0]?.statements[0]?.quotes[0]?.place, 'charts.pptx, slide 1');

  const changes = [
    { kind: 'remove_point', point_id: 's1' },
    { kind: 'move_point', point_id: 's3', to: 0 },
    { kind: 'reword_heading', point_id: 's3', text: 'All 7 regions' },
  ];
  assert.deepEqual(await app.post('change', { revision: story.revision, changes }), DONE);
  const changed = await app.story();
  assert.deepEqual(changed.points.map(({ id }) => id), ['s3', 's2', 's4', 's5', 's6']);
  assert.deepEqual([changed.points[0]?.isOwnWords, changed.warnings.map(({ id }) => id)], [true, ['s3']]);

  assert.deepEqual(await app.post('approve', { revision: changed.revision, replace: [] }), DONE);
  const done = await app.settled();
  assert.ok(done.making.state === 'ready', JSON.stringify(done.making));
  assert.equal(done.making.sceneTitles.length, 6);
  assert.equal(done.files?.video, 'of this story');
  const names = await readdir(app.folder);
  assert.ok(names.includes('plan.json') && !names.includes('.first-cut'));
  const editor = await (await fetch(`${app.origin}${app.prefix}/`)).text();
  assert.match(editor, /<title>Script editor/);
  assert.ok(editor.includes(`href="${app.prefix}/story">Story</a>`));
  // The slides are of the brief now; a new price is still that of the source.
  assert.equal((await app.price()).passages, 8);
});

test('a web page, which has no slides, leads to a video too, and its source is kept', async (t) => {
  const app = await openStoryApp(t, { page: '<title>Plans</title><h1>Plans</h1><p>We sell two plans to every team.</p><h2>Price</h2><p>The small plan costs ten dollars.</p>' });
  const first = await app.page();
  assert.deepEqual([first.files?.sourceName, first.files?.sourceProblem, first.files?.canKeepSlides], ['page.html', null, false]);
  await proposeFree(app);
  assert.deepEqual(await app.post('approve', { revision: (await app.story()).revision, replace: [] }), DONE);
  assert.equal((await app.settled()).making.state, 'ready');
  const page = await app.page();
  assert.deepEqual([page.files?.video, page.files?.sourceProblem], ['of this story', null]);
  assert.equal((await fetch(`${app.origin}${app.prefix}/`)).status, 200);
  assert.ok((await readdir(app.folder)).includes('source.json'));
});

test('a changed story is not approved any more, and its video is made again only when asked', async (t) => {
  const app = await openStoryApp(t);
  await proposeFree(app);
  const { revision } = await app.story();
  await app.post('approve', { revision, replace: [] });
  await app.settled();
  // Pressed again, as with a lost answer: nothing is asked and nothing is made.
  assert.deepEqual(await app.post('approve', { revision, replace: [] }), DONE);
  const editor = await connectEditor(app.server, app.prefix, () => '');
  await editor.change('/api/save', saveBody(await editor.view(), { scn_01: 'My words.' }));
  const planBefore = await readFile(join(app.folder, 'plan.json'), 'utf8');

  await app.post('change', { revision, changes: [{ kind: 'remove_point', point_id: 's1' }] });
  const { files } = await app.settled();
  assert.deepEqual([files?.story?.isApproved, files?.video], [false, 'other']);
  assert.equal(reasonOf(await app.post('approve', { revision: revision + 1, replace: [] })), 'would_replace_video');
  assert.equal(await readFile(join(app.folder, 'plan.json'), 'utf8'), planBefore);
  assert.equal((await app.story()).isApproved, false);

  assert.deepEqual(await app.post('approve', { revision: revision + 1, replace: ['would_replace_video'] }), DONE);
  const again = await app.settled();
  assert.deepEqual([again.files?.video, again.making.state], ['of this story', 'ready']);
  assert.equal(await readFile(join(app.folder, 'plan.previous.json'), 'utf8'), planBefore);
  assert.equal((await editor.view()).scenes.length, 6);
});

test('the slides can be kept as they are, once', async (t) => {
  const app = await openStoryApp(t);
  const deck = await readFile(join(app.folder, 'deck.json'), 'utf8');
  assert.deepEqual(await app.post('keep-slides', {}), DONE);
  const { making, files } = await app.settled();
  assert.ok(making.state === 'ready' && making.made === 'video');
  assert.match(making.noPictures ?? '', /cannot be played/);
  assert.deepEqual([files?.video, files?.canKeepSlides, await readFile(join(app.folder, 'deck.json'), 'utf8')], ['other', false, deck]);
  assert.equal(reasonOf(await app.post('keep-slides', {})), 'refused');
  assert.ok(!(await (await fetch(`${app.origin}${app.prefix}/`)).text()).includes('>Story<'));
});

test('a cut that fails leaves the earlier video as it was, and can be tried again', async (t) => {
  let isBroken = false;
  const app = await openStoryApp(t, { runCommand: async (argv, io) => (isBroken && argv[0] === 'plan' ? (io.stderr.write(`No luck in ${argv[1]}\n`), 1) : runCli(argv, io)) });
  assert.deepEqual(await app.post('keep-slides', {}), DONE);
  await app.settled();
  await proposeFree(app);
  const before = await Promise.all(['plan.json', 'deck.json'].map((name) => readFile(join(app.folder, name), 'utf8')));
  isBroken = true;
  const { revision } = await app.story();
  await app.post('approve', { revision, replace: ['would_replace_video'] });
  const failed = await app.settled();
  assert.ok(failed.making.state === 'failed' && failed.making.step === 'scenes');
  assert.match(failed.making.messages.join(), /^No luck in the folder of the video/);
  assert.deepEqual([failed.files?.story?.isApproved, failed.files?.video], [true, 'other']);
  assert.deepEqual(await Promise.all(['plan.json', 'deck.json'].map((name) => readFile(join(app.folder, name), 'utf8'))), before);
  isBroken = false;
  await app.post('approve', { revision, replace: ['would_replace_video'] });
  assert.equal((await app.settled()).files?.video, 'of this story');
});

test('a story and an approval that were left are found again by another run of the app', async (t) => {
  const first = await openStoryApp(t);
  await proposeFree(first);
  await first.server.close('SIGINT');
  const second = await openStoryApp(t, { folder: first.folder });
  const { revision } = await second.story();
  // As if the app was ended between the approval and the first cut.
  await second.post('approve', { revision, replace: [] });
  await second.settled();
  await rm(join(first.folder, 'plan.json'));
  await second.server.close('SIGINT');
  const third = await openStoryApp(t, { folder: first.folder });
  const { files } = await third.page();
  assert.deepEqual([files?.story?.isApproved, files?.video, files?.canKeepSlides], [true, 'none', false]);
  assert.deepEqual(await third.post('approve', { revision, replace: [] }), DONE);
  assert.equal((await third.settled()).files?.video, 'of this story');
});

test('an answer without the files always says that work is going on', async (t) => {
  const app = await openStoryApp(t);
  for (let round = 0; round < 5; round += 1) {
    const { turn } = await app.price();
    await app.post('propose', { ...QUESTION, turn, digest: null, replace: false });
    // Many at once, so that some are being answered in the moment in which the run ends.
    let isRunning = true;
    while (isRunning) {
      const pages = await Promise.all(Array.from({ length: 20 }, app.page));
      assert.ok(pages.every(({ files, run }) => files !== null || run.state === 'running'));
      assert.ok(pages.every(({ files, run }) => run.state !== 'ended' || files?.story !== null));
      isRunning = pages.some(({ run }) => run.state === 'running');
    }
  }
});

// ── Money ────────────────────────────────────────────────────────────────────

test('a price is paid once: a second press, a second tab and a request sent again start nothing', async (t) => {
  const held = heldAnswers();
  const app = await openStoryApp(t, { key: FAKE_KEY, fetch: held.fetch });
  assert.equal((await app.page()).noPaidReason, null);
  const price = await app.price();
  assert.match(price.atMost, /^\$0\.\d\d$/);
  assert.equal(held.requests.length, 0);

  const body = { ...QUESTION, turn: price.turn, digest: price.digest, replace: false };
  const pressed = await Promise.all([app.post('propose', body), app.post('propose', body)]);
  assert.deepEqual(pressed.map(reasonOf).sort(), ['busy', 'ok']);
  await untilSent(held.requests);
  // Another tab finds the run, and no work beside it.
  const running = await app.page();
  assert.ok(running.run.state === 'running' && running.run.isPaid && running.files === null);
  for (const [name, sent] of [['propose', body], ['price', QUESTION], ['approve', { revision: 1, replace: [] }], ['keep-slides', {}]] as const) {
    assert.equal(reasonOf(await app.post(name, sent)), 'busy', name);
  }
  held.letGo();
  const { run } = await app.settled();
  assert.ok(run.state === 'ended' && run.result === 'written' && run.cost !== null, JSON.stringify(run));
  const sentCount = held.requests.length;
  assert.equal(sentCount, 2);

  // The price is still on the page of the other tab.
  assert.equal(reasonOf(await app.post('propose', body)), 'price_used');
  assert.equal(reasonOf(await app.post('propose', { ...body, replace: true })), 'price_used');
  assert.equal(held.requests.length, sentCount);
  assert.equal((await app.story()).title, 'Written by a model');
});

test('a paid run that fails says what it may have cost, and needs a new approval', async (t) => {
  const fake = createFakeAnthropicFetch(() => ({ status: 529 }));
  const app = await openStoryApp(t, { key: FAKE_KEY, fetch: fake.fetch });
  const { turn, digest } = await app.price();
  const body = { ...QUESTION, turn, digest, replace: false };
  assert.deepEqual(await app.post('propose', body), DONE);
  const { run, files } = await app.settled();
  assert.ok(run.state === 'ended' && run.result === 'failed' && run.cost !== null && run.cost !== 'unknown');
  assert.match(run.cost.atMost, /^\$0\.\d\d$/);
  assert.equal(files?.story, null);
  const sentCount = fake.requests.length;
  assert.equal(reasonOf(await app.post('propose', body)), 'price_used');
  assert.equal(fake.requests.length, sentCount);
  assert.equal((await app.price()).turn, turn + 1);
});

test('Stop ends a paid run, and nothing more is sent', async (t) => {
  const held = heldAnswers();
  const app = await openStoryApp(t, { key: FAKE_KEY, fetch: held.fetch });
  assert.equal(reasonOf(await app.post('stop', {})), 'refused');
  const { turn, digest } = await app.price();
  await app.post('propose', { ...QUESTION, turn, digest, replace: false });
  await untilSent(held.requests);
  assert.deepEqual(await app.post('stop', {}), DONE);
  const { run } = await app.settled();
  assert.ok(run.state === 'ended' && run.result === 'stopped' && run.cost !== null);
  held.letGo();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(held.requests.length, 1);
  assert.equal((await app.settled()).files?.story, null);
});

test('Ctrl-C stops a paid run, writes down its cost and gives the exit code of a stopped run', async (t) => {
  const held = heldAnswers();
  const app = await openStoryApp(t, { key: FAKE_KEY, fetch: held.fetch });
  const { turn, digest } = await app.price();
  await app.post('propose', { ...QUESTION, turn, digest, replace: false });
  await untilSent(held.requests);
  assert.equal(await app.server.close('SIGINT'), 130);
  assert.match(await readFile(join(app.folder, 'story-cost-history.jsonl'), 'utf8'), /"outcome":"stopped"/);
  assert.equal(held.requests.length, 1);
  // main.ts does not wait for an answer that is still to come; a test would.
  held.letGo();
});

// A home folder without a tracking choice, and a trace storage in it.
async function trackingFolder(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'briefrender-story-tracking-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const store = join(home, 'traces');
  await mkdir(store);
  return { store, env: { HOME: home, BRIEFRENDER_TRACE_STORE: store } };
}

test('with a trace storage the price says where the records go, and the run leaves its trace there without a word', async (t) => {
  const { store, env } = await trackingFolder(t);
  const app = await openStoryApp(t, { key: FAKE_KEY, env, fetch: createFakeAnthropicFetch(goodAnswer).fetch });
  const { turn, digest, tracking } = await app.price();
  assert.equal(tracking, `Tracking is turned on: the cost and the times of the run, but not the text, are also saved at ${store}.`);
  await app.post('propose', { ...QUESTION, turn, digest, replace: false });
  const { run } = await app.settled();
  assert.ok(run.state === 'ended' && run.result === 'written', JSON.stringify(run));
  assert.deepEqual(run.messages, []);
  const [name = '', ...others] = await readdir(store);
  assert.deepEqual(others, []);
  assert.match(await readFile(join(store, name), 'utf8'), /"briefrender\.story"/);

  const withText = await openStoryApp(t, { key: FAKE_KEY, env: { ...env, BRIEFRENDER_TRACE_CONTENT: '1' } });
  assert.equal((await withText.price()).tracking, `Tracking is turned on: the same text and the answers are also saved at ${store}.`);
});

test('the end of the app waits until the trace of a stopped run was sent, and says when it was not', async (t) => {
  for (const status of [200, 401]) {
    let answered = 0;
    const server = createServer((request, response) => {
      request.resume();
      setTimeout(() => {
        answered += 1;
        response.writeHead(status, { 'content-type': 'application/json' }).end('{}');
      }, 200);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const { env } = await trackingFolder(t);
    const tracked = { HOME: env.HOME, LANGFUSE_BASE_URL: address, LANGFUSE_PUBLIC_KEY: 'public-not-real', LANGFUSE_SECRET_KEY: 'secret-not-real' };
    let printed = '';
    const stream = { write: (text: string) => (printed += text) };
    const held = heldAnswers();
    const app = await openStoryApp(t, { key: FAKE_KEY, env: tracked, fetch: held.fetch, terminal: { stdout: stream, stderr: stream } });
    t.after(held.letGo);
    assert.equal((await app.settled()).title, 'Charts');
    const { turn, digest } = await app.price();
    await app.post('propose', { ...QUESTION, turn, digest, replace: false });
    await untilSent(held.requests);

    assert.equal(await app.server.close('SIGINT'), 130);
    assert.equal(answered, 1);
    assert.match(printed, /The story of Charts was stopped\. It may have cost up to /);
    assert.equal(printed.includes(`The trace of this run could not be sent to ${address} (HTTP 401).`), status === 401, printed);
  }
});

test('nothing paid starts without the key, with another digest or after the source has changed', async (t) => {
  const fake = createFakeAnthropicFetch(goodAnswer);
  const without = await openStoryApp(t, { fetch: fake.fetch });
  const price = await without.price();
  const refused = await without.post<StoryDoneReply>('propose', { ...QUESTION, turn: price.turn, digest: price.digest, replace: false });
  assert.ok(!refused.ok && /ANTHROPIC_API_KEY/.test(refused.messages.join()));

  const app = await openStoryApp(t, { key: FAKE_KEY, fetch: fake.fetch });
  const { turn, digest } = await app.price();
  const body = { ...QUESTION, turn, digest, replace: false };
  assert.equal(reasonOf(await app.post('propose', { ...body, digest: '' })), 'approval_does_not_fit');
  assert.equal(reasonOf(await app.post('propose', { ...body, audience: 'public' })), 'approval_does_not_fit');
  const deckPath = join(app.folder, 'deck.json');
  await writeFile(deckPath, (await readFile(deckPath, 'utf8')).replaceAll('North', 'Nord'));
  assert.equal(reasonOf(await app.post('propose', body)), 'approval_does_not_fit');
  assert.equal(fake.requests.length, 0);
  assert.equal((await app.page()).run.state, 'none');
});

test('the key is in no answer and in no file', async (t) => {
  const fake = createFakeAnthropicFetch(goodAnswer);
  const app = await openStoryApp(t, { key: FAKE_KEY, fetch: fake.fetch });
  const { turn, digest } = await app.price();
  await app.post('propose', { ...QUESTION, turn, digest, replace: false });
  assert.ok(!JSON.stringify(await app.settled()).includes(FAKE_KEY));
  const entries = await readdir(app.folder, { recursive: true, withFileTypes: true });
  for (const file of entries.filter((entry) => entry.isFile())) {
    assert.ok(!(await readFile(join(file.parentPath, file.name), 'utf8')).includes(FAKE_KEY), file.name);
  }
});

test('no price is shown as less than it is', () => {
  assert.deepEqual([0, 0.0001, 0.29, 0.44, 0.4401, 1.005].map(centsRoundedUp), ['$0.00', '$0.01', '$0.29', '$0.44', '$0.45', '$1.01']);
});

// ── What is asked and refused ────────────────────────────────────────────────

test("a person's changes and an old page: asked first, or refused", async (t) => {
  const app = await openStoryApp(t);
  await proposeFree(app);
  const { revision } = await app.story();
  const reword = { revision, changes: [{ kind: 'reword_title', text: 'Mine' }] };
  assert.deepEqual(await app.post('change', reword), DONE);
  assert.equal(reasonOf(await app.post('change', reword)), 'stale_revision');
  assert.equal(reasonOf(await app.post('approve', { revision, replace: [] })), 'stale_revision');
  const { turn } = await app.price();
  const body = { ...QUESTION, turn, digest: null, replace: false };
  assert.equal(reasonOf(await app.post('propose', body)), 'would_replace_changes');
  assert.equal((await app.story()).title, 'Mine');
  // The same price still counts: nothing had started.
  assert.deepEqual(await app.post('propose', { ...body, replace: true }), DONE);
  assert.notEqual((await app.story()).title, 'Mine');

  await writeFile(join(app.folder, 'brief.json'), '{"mine": true}');
  const now = (await app.story()).revision;
  assert.equal(reasonOf(await app.post('approve', { revision: now, replace: [] })), 'would_replace_brief');
  assert.deepEqual(await app.post('approve', { revision: now, replace: ['would_replace_brief'] }), DONE);
  await app.settled();
});

test('requests from elsewhere and of another shape change nothing', async (t) => {
  const app = await openStoryApp(t);
  for (const headers of [{ origin: 'http://evil.example' }, { 'x-script-token': '0'.repeat(64) }, { 'content-type': 'text/plain' }]) {
    assert.equal(reasonOf(await app.post('keep-slides', {}, headers as unknown as Record<string, string>)), 'refused');
  }
  const wrong = [['keep-slides', { more: 1 }], ['price', { audience: 'all', outcome: 'x' }], ['price', { ...QUESTION, outcome: ' ' }], ['propose', QUESTION], ['approve', { revision: 1 }], ['change', { revision: 1, changes: [], path: '/' }], ['nothing', {}]] as const;
  for (const [name, body] of wrong) {
    assert.equal(reasonOf(await app.post(name, body)), 'refused', name);
  }
  assert.deepEqual((await readdir(app.folder)).filter((name) => /plan|story/.test(name)), []);
  assert.equal((await fetch(`${app.origin}/projects/${'0'.repeat(32)}/story/page`)).status, 404);
  assert.equal((await fetch(`${app.origin}/projects/${'0'.repeat(32)}/story`)).status, 404);
});

test('the page knows the limits of the story step', () => {
  assert.deepEqual(STORY_LIMITS, { outcome: 200, title: MAX_TITLE_CHARACTERS, heading: MAX_HEADING_CHARACTERS, statement: MAX_STATEMENT_CHARACTERS });
  assert.ok(StoryRequestSchema.safeParse({ ...QUESTION, outcome: 'x'.repeat(200) }).success);
  assert.ok(!StoryRequestSchema.safeParse({ ...QUESTION, outcome: 'x'.repeat(201) }).success);
});
