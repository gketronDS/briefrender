// The spoken words of a video through the web app: their price, the approval, and that nothing is
// sent or replaced without it. The model is always a fake one.
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { TestContext } from 'node:test';
import type { MessagesRequestBody } from '../../orchestrator/gateway/model-gateway.ts';
import { createFakeAnthropicFetch } from '../../orchestrator/gateway/testing/fake-anthropic.ts';
import type { FakeAnswer } from '../../orchestrator/gateway/testing/fake-anthropic.ts';
import { connectEditor, saveBody } from '../../script-editor/testing/editor-client.ts';
import { createFolderProjects } from './folder-projects.ts';
import { stoppedLine } from './project-story.ts';
import { LOCAL_PRINCIPAL } from './web-app.ts';
import type { StoryDoneReply, WordsPrice, WordsPriceReply } from './story-types.ts';
import { FAKE_KEY, openStoryApp, QUESTION, removeScratch } from './testing/story-app.ts';
import type { StoryApp } from './testing/story-app.ts';

after(removeScratch);
const DONE = { ok: true };

// One scene for each slide, and a sentence that no slide holds.
function speaker({ messages }: MessagesRequestBody): FakeAnswer {
  const prompt = messages[0].content[0].text;
  const usage = { input_tokens: 1_000, output_tokens: 200 };
  if (prompt.includes('\n<evidence>\n')) {
    // The slide with the title has nothing to cite.
    const evidence = /^- \[([^\]]+)\] "/m.exec(prompt)?.[1];
    return { text: JSON.stringify({ sentences: evidence === undefined ? [] : [{ text: 'This is what it means for you.', evidence_refs: [evidence] }] }), usage };
  }
  const units = [...prompt.matchAll(/<unit id="([^"]+)"/g)].map(([, id]) => ({ unit_ids: [id], featured_element_ids: [], summary: 'A slide.' }));
  return units.length === 0 ? { text: 'A chart.', usage } : { text: JSON.stringify({ outline: 'All slides.', scenes: units, dropped_unit_ids: [] }), usage };
}

async function openVideo(t: TestContext, options: { key?: string; env?: Record<string, string>; fetch?: typeof fetch }): Promise<StoryApp> {
  const app = await openStoryApp(t, options);
  assert.deepEqual(await app.post('keep-slides', {}), DONE);
  assert.equal((await app.settled()).making.state, 'ready');
  return app;
}

async function priceOf(app: StoryApp): Promise<WordsPrice> {
  const reply = await app.post<WordsPriceReply>('words-price', {});
  return reply.ok ? reply.price : assert.fail(reply.messages.join());
}

const reasonOf = (reply: StoryDoneReply) => (reply.ok ? 'ok' : reply.reason);
const planText = (app: StoryApp) => readFile(join(app.folder, 'plan.json'), 'utf8');

test('approved words take the place of the copied ones, and one price is one run', async (t) => {
  const fake = createFakeAnthropicFetch(speaker);
  const app = await openVideo(t, { key: FAKE_KEY, fetch: fake.fetch });
  const copied = await planText(app);
  assert.deepEqual((await app.page()).files?.words, { areCopied: true, areChanged: false, viewer: null });
  const { atMost, turn, digest } = await priceOf(app);
  assert.match(atMost, /^\$\d+\.\d\d$/);
  assert.equal(fake.requests.length, 0);

  const body = { turn, digest, replace: false };
  const pressed = await Promise.all([app.post('write-words', body), app.post('write-words', body)]);
  assert.deepEqual(pressed.map(reasonOf).sort(), ['busy', 'ok']);
  const { run, files } = await app.settled();
  assert.ok(run.state === 'ended' && run.what === 'words' && run.result === 'written', JSON.stringify(run));
  assert.ok(run.cost !== null && run.cost !== 'unknown' && run.cost.known !== '$0.00');
  assert.deepEqual(files?.words, { areCopied: false, areChanged: false, viewer: null });
  assert.match(await planText(app), /This is what it means for you/);
  assert.equal(await readFile(join(app.folder, 'plan.previous.json'), 'utf8'), copied);

  const sentCount = fake.requests.length;
  assert.equal(reasonOf(await app.post('write-words', { ...body, replace: true })), 'price_used');
  const again = await priceOf(app);
  assert.equal(reasonOf(await app.post('write-words', { turn: again.turn, digest: again.digest, replace: false })), 'would_replace_words');
  assert.equal(fake.requests.length, sentCount);
});

test('the words are written for the viewer of the story', async (t) => {
  const fake = createFakeAnthropicFetch(speaker);
  const app = await openStoryApp(t, { key: FAKE_KEY, fetch: fake.fetch });
  assert.equal(reasonOf(await app.post('write-words', { turn: 0, digest: '', replace: false })), 'refused');
  await app.post('propose', { ...QUESTION, turn: (await app.price()).turn, digest: null, replace: false });
  const { revision } = await app.story();
  assert.deepEqual(await app.post('approve', { revision, replace: [] }), DONE);
  assert.deepEqual((await app.settled()).files?.words?.viewer, QUESTION);
  const { turn, digest } = await priceOf(app);
  await app.post('write-words', { turn, digest, replace: false });
  const { files, run } = await app.settled();
  assert.equal(files?.words?.areCopied, false, JSON.stringify(run));
  assert.equal(files?.video, 'of this story');
  const narrations = fake.requests.map(({ body }) => body.messages[0].content[0].text).filter((prompt) => prompt.includes('\n<evidence>\n'));
  assert.ok(narrations.length > 0);
  for (const prompt of narrations) {
    assert.match(prompt, /The viewer is a client/);
    assert.ok(prompt.includes(QUESTION.outcome));
  }
});

test('nothing is sent without the key, with another digest, or over words of the person', async (t) => {
  const fake = createFakeAnthropicFetch(speaker);
  const without = await openVideo(t, { fetch: fake.fetch });
  const refused = await without.post<StoryDoneReply>('write-words', { ...(await sendable(without)), replace: false });
  assert.ok(!refused.ok && /ANTHROPIC_API_KEY/.test(refused.messages.join()));

  const app = await openVideo(t, { key: FAKE_KEY, fetch: fake.fetch });
  const body = { ...(await sendable(app)), replace: false };
  assert.equal(reasonOf(await app.post('write-words', { ...body, digest: 'other' })), 'approval_does_not_fit');
  const path = join(app.folder, 'plan.json');
  await writeFile(path, JSON.stringify({ ...JSON.parse(await planText(app)), revision: 1 }));
  assert.equal(reasonOf(await app.post('write-words', body)), 'would_replace_words');
  assert.equal(fake.requests.length, 0);
});

// A model that answers only after letGo(). sent() waits for the first request.
function heldModel() {
  let count = 0;
  let letGo = () => {};
  const answer = new Promise<void>((resolve) => (letGo = resolve));
  const fetchHeld = (async () => {
    count += 1;
    await answer;
    return new Response('{}', { status: 400 });
  }) as unknown as typeof fetch;
  async function sent(): Promise<number> {
    while (count === 0) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return count;
  }
  return { fetch: fetchHeld, sent, letGo: () => letGo() };
}

async function sendable(app: StoryApp): Promise<{ turn: number; digest: string }> {
  const { turn, digest } = await priceOf(app);
  return { turn, digest };
}

test('a run that fails or is stopped keeps the words, and says what it may have cost', async (t) => {
  const failing = await openVideo(t, { key: FAKE_KEY, fetch: createFakeAnthropicFetch(() => ({ status: 529 })).fetch });
  const before = await planText(failing);
  assert.deepEqual(await failing.post('write-words', { ...(await sendable(failing)), replace: false }), DONE);
  const failed = (await failing.settled()).run;
  assert.ok(failed.state === 'ended' && failed.result === 'failed' && failed.cost !== null && failed.cost !== 'unknown', JSON.stringify(failed));
  assert.notEqual(failed.cost.atMost, '$0.00');
  assert.equal(await planText(failing), before);

  const held = heldModel();
  const app = await openVideo(t, { key: FAKE_KEY, fetch: held.fetch });
  await app.post('write-words', { ...(await sendable(app)), replace: false });
  const waiting = await held.sent();
  assert.deepEqual(await app.post('stop', {}), DONE);
  const stopped = (await app.settled()).run;
  assert.ok(stopped.state === 'ended' && stopped.result === 'stopped' && stopped.cost !== null, JSON.stringify(stopped));
  assert.equal(await held.sent(), waiting);
  assert.equal((await app.page()).files?.words?.areCopied, true);
  held.letGo();
});

test('during a run the editor saves nothing, and no other video starts a paid run', async (t) => {
  const held = heldModel();
  const app = await openVideo(t, { key: FAKE_KEY, fetch: held.fetch });
  const other = join(app.folder, '..', 'Other');
  await cp(app.folder, other, { recursive: true });
  const editor = await connectEditor(app.server, app.prefix, () => '');
  const view = await editor.view();
  await app.post('write-words', { ...(await sendable(app)), replace: false });
  const waiting = await held.sent();

  assert.match((await editor.change('/api/save', saveBody(view, { scn_01: 'My words.' }))).text, /"busy"/);
  const projects = await (await createFolderProjects(join(app.folder, '..'))).list(LOCAL_PRINCIPAL);
  const otherPrefix = projects.map(({ id }) => `/projects/${id}`).find((prefix) => prefix !== app.prefix);
  await app.switchTo(otherPrefix ?? assert.fail('no other project'));
  assert.equal(reasonOf(await app.post('write-words', { ...(await sendable(app)), replace: false })), 'busy');
  assert.equal(await held.sent(), waiting);
  await app.switchTo(app.prefix);
  await app.post('stop', {});
  await app.settled();
  held.letGo();
});

test('words are replaced only once the earlier ones are kept, and what was done is said', async (t) => {
  // A folder stands where a file must be written.
  const block = (app: StoryApp, name: string) => mkdir(join(app.folder, name));
  const blocked = await openVideo(t, { key: FAKE_KEY, fetch: createFakeAnthropicFetch(speaker).fetch });
  const before = await planText(blocked);
  await block(blocked, 'plan.previous.json');
  await blocked.post('write-words', { ...(await sendable(blocked)), replace: false });
  const failed = (await blocked.settled()).run;
  assert.ok(failed.state === 'ended' && failed.result === 'failed' && failed.cost !== null && failed.cost !== 'unknown', JSON.stringify(failed));
  assert.equal(await planText(blocked), before);

  // The cost record fails during the run, after the command has looked whether it can write.
  let app: StoryApp | null = null;
  const fake = createFakeAnthropicFetch(speaker);
  const blocking = (async (url: URL, init: RequestInit) => {
    if (fake.requests.length === 0 && app !== null) {
      await rm(join(app.folder, 'plan-cost.json'), { force: true });
      await block(app, 'plan-cost.json').catch(() => {});
    }
    return fake.fetch(url, init);
  }) as unknown as typeof fetch;
  app = await openVideo(t, { key: FAKE_KEY, fetch: blocking });
  await app.post('write-words', { ...(await sendable(app)), replace: false });
  const { run, files } = await app.settled();
  assert.ok(run.state === 'ended' && run.result === 'written' && /Cannot write output/.test(run.messages.join()), JSON.stringify(run));
  assert.equal(files?.words?.areCopied, false);
  assert.equal(await readFile(join(app.folder, 'plan.previous.json'), 'utf8'), before);
});

test('a video from before changes could be noticed is asked about, and then gets new words', async (t) => {
  const app = await openVideo(t, { key: FAKE_KEY, fetch: createFakeAnthropicFetch(speaker).fetch });
  await rm(join(app.folder, 'plan-written.json'));
  assert.equal((await app.page()).files?.words?.areChanged, false);
  const body = await sendable(app);
  const asked = await app.post<StoryDoneReply>('write-words', { ...body, replace: false });
  assert.ok(!asked.ok && asked.reason === 'would_replace_words' && /Nothing shows whether/.test(asked.messages.join()));
  assert.deepEqual(await app.post('write-words', { ...body, replace: true }), DONE);
  assert.equal((await app.settled()).files?.words?.areCopied, false);
});

test('LangSmith tracing stops a run before anything is sent', async (t) => {
  const fake = createFakeAnthropicFetch(speaker);
  const app = await openVideo(t, { key: FAKE_KEY, env: { LANGSMITH_TRACING: 'true' }, fetch: fake.fetch });
  const reply = await app.post<StoryDoneReply>('write-words', { ...(await sendable(app)), replace: false });
  assert.ok(!reply.ok && /LANGSMITH_TRACING/.test(reply.messages.join()));
  assert.equal(fake.requests.length, 0);
});

test('the terminal does not call a run free when its cost is not known', () => {
  const ended = { state: 'ended', what: 'words', isPaid: true, result: 'stopped', messages: [] as string[] } as const;
  assert.match(stoppedLine('Pilot', { ...ended, cost: 'unknown' }), /not known/);
  assert.match(stoppedLine('Pilot', { ...ended, cost: null }), /cost nothing/);
  assert.match(stoppedLine('Pilot', { ...ended, cost: { known: '$0.01', atMost: '$0.05' } }), /up to \$0\.05/);
});
