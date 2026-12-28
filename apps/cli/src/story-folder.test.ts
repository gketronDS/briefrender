// The story functions on real folders. The paid path runs with a fake fetch and a key that is not
// real: nothing here can reach a model provider.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { readBrief } from '../../../packages/contracts/src/brief.ts';
import { FIXTURE_DECKS_DIR } from '../../media-executor/src/testing/fixture-decks.ts';
import { createFakeAnthropicFetch } from '../../orchestrator/gateway/testing/fake-anthropic.ts';
import type { FakeAnswer } from '../../orchestrator/gateway/testing/fake-anthropic.ts';
import type { MessagesRequestBody } from '../../orchestrator/gateway/model-gateway.ts';
import { EXAMPLE_REQUEST, exampleMaterial, exampleReply, verdictsFor } from '../../orchestrator/story/testing/example-story.ts';
import { runBriefCommand } from './brief-command.ts';
import { approveStory, changeStory, previewStory, proposeStory, readStory } from './story-folder.ts';
import type { StoryEnvironment } from './story-folder.ts';
import type { StoryState } from './story-results.ts';

const PAID_ENV = { ANTHROPIC_API_KEY: 'test-key-not-real' };
const folders: string[] = [];
after(() => Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true }))));

async function sourceFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-story-'));
  folders.push(folder);
  await writeFile(join(folder, 'source.json'), JSON.stringify(exampleMaterial()));
  return folder;
}

const refusingFetch: typeof fetch = async () => {
  throw new Error('this test must not send any request');
};
const FREE: StoryEnvironment = { env: {}, fetch: refusingFetch };

function goodAnswer(body: MessagesRequestBody): FakeAnswer {
  const isCheck = body.messages[0].content[0].text.startsWith('You check the claims');
  const reply = isCheck ? verdictsFor(['title', 's1', 's1_1', 's2', 's2_1']) : exampleReply();
  return { text: JSON.stringify(reply), usage: { input_tokens: 1_000, output_tokens: 200 } };
}

async function approvedDigest(folder: string): Promise<string> {
  const preview = await previewStory(folder, EXAMPLE_REQUEST);
  assert.equal(preview.status, 'ready');
  return preview.status === 'ready' ? preview.digest : '';
}

async function proposed(folder: string): Promise<StoryState> {
  const result = await proposeStory(folder, EXAMPLE_REQUEST, { kind: 'stand_in' }, FREE);
  assert.equal(result.status, 'proposed', JSON.stringify(result));
  return result as StoryState;
}

function codeOf(result: { status: string }): string {
  return 'code' in result ? String(result.code) : result.status;
}

test('from a source to a brief that makes slides, for free', async () => {
  const folder = await sourceFolder();
  assert.deepEqual(await readStory(folder), { status: 'not_proposed' });
  const { story } = await proposed(folder);
  assert.deepEqual(story.written_by, { kind: 'stand_in' });
  assert.deepEqual(story.request, EXAMPLE_REQUEST);

  const changed = await changeStory(folder, 1, [{ kind: 'reword_title', text: 'Bread for you' }]);
  assert.equal(codeOf(changed), 'proposed');
  const approved = await approveStory(folder, 2);
  assert.equal(approved.status, 'approved', JSON.stringify(approved));
  assert.equal((await readStory(folder)).status, 'approved');

  const brief = readBrief(await readFile(join(folder, 'brief.json')));
  assert.equal(brief.status === 'valid' ? brief.brief.title : '', 'Bread for you');
  const quiet = { stdout: { write: () => {} }, stderr: { write: () => {} } };
  assert.equal(await runBriefCommand([join(folder, 'brief.json'), '--out', folder], quiet), 0);
  // The slides are in deck.json now; the source is still known.
  assert.equal(codeOf(await previewStory(folder, EXAMPLE_REQUEST)), 'ready');
});

test('an old page cannot change or approve a newer story', async () => {
  const folder = await sourceFolder();
  await proposed(folder);
  await changeStory(folder, 1, [{ kind: 'reword_title', text: 'Bread for you' }]);
  assert.equal(codeOf(await changeStory(folder, 1, [{ kind: 'remove_point', point_id: 's1' }])), 'stale_revision');
  assert.equal(codeOf(await approveStory(folder, 1)), 'stale_revision');
  assert.ok(!(await readdir(folder)).includes('brief.json'));
});

test('the free story is called what the person called the video, when that fits on a slide', async () => {
  const folder = await sourceFolder();
  const titled = async (freeTitle: string) => {
    const result = await proposeStory(folder, EXAMPLE_REQUEST, { kind: 'stand_in' }, FREE, { freeTitle });
    return result.status === 'proposed' ? [result.story.title, result.story.title_own_words, result.story.changed_by_person] : codeOf(result);
  };
  assert.deepEqual(await titled('Results of 2026'), ['Results of 2026', true, false]);
  assert.deepEqual(await titled('売上'), ['A story to try the steps with', false, false]);
});

test("a person's work is replaced only when asked", async () => {
  const folder = await sourceFolder();
  await proposed(folder);
  await changeStory(folder, 1, [{ kind: 'reword_title', text: 'Bread for you' }]);
  assert.equal(codeOf(await proposeStory(folder, EXAMPLE_REQUEST, { kind: 'stand_in' }, FREE)), 'would_replace_changes');
  const replaced = await proposeStory(folder, EXAMPLE_REQUEST, { kind: 'stand_in' }, FREE, { replace: true });
  assert.equal(replaced.status === 'proposed' ? replaced.story.revision : 0, 3);

  await approveStory(folder, 3);
  await changeStory(folder, 3, [{ kind: 'remove_point', point_id: 's1' }]);
  // Its own earlier brief may go; one that a person edited may not.
  assert.equal(codeOf(await approveStory(folder, 4)), 'approved');
  await writeFile(join(folder, 'brief.json'), '{"mine": true}');
  assert.equal(codeOf(await approveStory(folder, 4)), 'would_replace_brief');
  assert.equal(codeOf(await approveStory(folder, 4, { replace: true })), 'approved');
});

test('a paid proposal needs the digest of this very source and request', async () => {
  const folder = await sourceFolder();
  const digest = await approvedDigest(folder);
  const environment = { env: PAID_ENV, fetch: refusingFetch };
  const otherRequest = { ...EXAMPLE_REQUEST, audience: 'public' };
  assert.equal(codeOf(await proposeStory(folder, otherRequest, { kind: 'paid', digest }, environment)), 'approval_does_not_fit');
  assert.equal(codeOf(await proposeStory(folder, EXAMPLE_REQUEST, { kind: 'paid', digest: '' }, environment)), 'approval_does_not_fit');
  assert.equal(codeOf(await proposeStory(folder, EXAMPLE_REQUEST, { kind: 'paid', digest }, FREE)), 'not_set_up');
  assert.deepEqual(await readStory(folder), { status: 'not_proposed' });
});

test('a paid proposal records what it spent, and the same run again costs nothing', async () => {
  const folder = await sourceFolder();
  const digest = await approvedDigest(folder);
  const fake = createFakeAnthropicFetch(goodAnswer);
  const environment = { env: PAID_ENV, fetch: fake.fetch };
  const first = await proposeStory(folder, EXAMPLE_REQUEST, { kind: 'paid', digest }, environment);
  assert.equal(first.status, 'proposed', JSON.stringify(first));
  assert.ok(first.status === 'proposed' && first.cost.known > 0 && first.cost.known === first.cost.atMost);
  const second = await proposeStory(folder, EXAMPLE_REQUEST, { kind: 'paid', digest }, environment);
  assert.equal(second.status === 'proposed' ? second.cost.known : -1, 0);
  assert.equal(fake.requests.length, 2);
  const history = (await readFile(join(folder, 'story-cost-history.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(history.map((line) => line.outcome), ['ok', 'ok']);
  const everything = await Promise.all((await readdir(folder)).filter((name) => name.includes('.')).map((name) => readFile(join(folder, name), 'utf8')));
  assert.ok(everything.every((text) => !text.includes(PAID_ENV.ANTHROPIC_API_KEY)));
});

test('a paid run that fails keeps the earlier story and says what it may have cost', async () => {
  const folder = await sourceFolder();
  const { story } = await proposed(folder);
  const fake = createFakeAnthropicFetch(() => ({ status: 529 }));
  const failed = await proposeStory(folder, EXAMPLE_REQUEST, { kind: 'paid', digest: await approvedDigest(folder) }, { env: PAID_ENV, fetch: fake.fetch });
  assert.equal(codeOf(failed), 'model_failed');
  // Nobody knows if a request without an answer is billed, so it is not shown as free.
  assert.ok(failed.status === 'refused' && failed.cost !== null && failed.cost.known === 0 && failed.cost.atMost > 0);
  const after = await readStory(folder);
  assert.deepEqual('story' in after ? after.story : null, story);
});

test('a stopped run sends nothing more and keeps the earlier story', async () => {
  const folder = await sourceFolder();
  const digest = await approvedDigest(folder);
  const controller = new AbortController();
  const fake = createFakeAnthropicFetch((body) => {
    controller.abort();
    return goodAnswer(body);
  });
  const stopped = await proposeStory(folder, EXAMPLE_REQUEST, { kind: 'paid', digest }, { env: PAID_ENV, fetch: fake.fetch, signal: controller.signal });
  assert.equal(codeOf(stopped), 'stopped');
  assert.ok(stopped.status === 'refused' && stopped.cost !== null);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(fake.requests.length, 1);
  assert.deepEqual(await readStory(folder), { status: 'not_proposed' });
});

test('requests and changes of a wrong shape are refused in words', async () => {
  const folder = await sourceFolder();
  const noOutcome = await previewStory(folder, { audience: 'client', outcome: '  ' });
  assert.equal(noOutcome.status === 'refused' ? noOutcome.message : '', 'What the viewer should be able to do cannot be used: must not be blank.');
  await proposed(folder);
  assert.equal(codeOf(await changeStory(folder, 1, [{ kind: 'explode' }])), 'bad_request');
  assert.equal(codeOf(await changeStory(folder, 1, [])), 'bad_request');
});

test('a folder without a source, and a link out of the folder, are refused', async () => {
  const empty = await mkdtemp(join(tmpdir(), 'briefrender-story-'));
  folders.push(empty);
  assert.equal(codeOf(await previewStory(empty, EXAMPLE_REQUEST)), 'no_source');
  assert.equal(codeOf(await changeStory(empty, 1, [{ kind: 'reword_title', text: 'x' }])), 'no_story');
  const folder = await sourceFolder();
  await symlink(join(empty, 'elsewhere.json'), join(folder, 'story.json'));
  assert.equal(codeOf(await proposeStory(folder, EXAMPLE_REQUEST, { kind: 'stand_in' }, FREE)), 'cannot_write');
});

function otherSource() {
  return { ...exampleMaterial(), id: 'src_ffffffffffffffff', title: 'Cars' };
}

async function pptxDeck(): Promise<string> {
  return readFile(join(FIXTURE_DECKS_DIR, 'basic-shapes.deck.json'), 'utf8');
}

test('a source.json beside a deck of another file is not overwritten', async () => {
  const folder = await sourceFolder();
  await writeFile(join(folder, 'deck.json'), await pptxDeck());
  const refused = await proposeStory(folder, EXAMPLE_REQUEST, { kind: 'stand_in' }, FREE);
  assert.match(refused.status === 'refused' ? refused.message : '', /two sources, deck\.json and source\.json/);
  assert.deepEqual(JSON.parse(await readFile(join(folder, 'source.json'), 'utf8')), exampleMaterial());
});

test('a new deck takes the place of the source that an earlier proposal kept', async () => {
  const folder = await sourceFolder();
  await proposed(folder);
  await writeFile(join(folder, 'deck.json'), await pptxDeck());
  assert.notEqual((await proposed(folder)).story.source.id, exampleMaterial().id);
});

test('a story about another source is not approved', async () => {
  const folder = await sourceFolder();
  await proposed(folder);
  await writeFile(join(folder, 'source.json'), JSON.stringify(otherSource()));
  assert.equal(codeOf(await approveStory(folder, 1)), 'source_changed');
  assert.ok(!(await readdir(folder)).includes('brief.json'));
});

test('an approved story is replaced only when asked', async () => {
  const folder = await sourceFolder();
  await proposed(folder);
  await approveStory(folder, 1);
  assert.equal(codeOf(await proposeStory(folder, EXAMPLE_REQUEST, { kind: 'stand_in' }, FREE)), 'would_replace_changes');
});

test('a source whose words changed under the same id cannot be approved, and one read anew can', async () => {
  const folder = await sourceFolder();
  await proposed(folder);
  const material = exampleMaterial();
  const readAnew = { ...material, passages: material.passages.map((passage, index) => ({ ...passage, id: `p${index + 7}` })) };
  const changed = { ...material, passages: material.passages.map((passage) => ({ ...passage, text: passage.text.replace('two days', 'nine days') })) };
  await writeFile(join(folder, 'source.json'), JSON.stringify(changed));
  assert.equal(codeOf(await approveStory(folder, 1)), 'source_changed');
  await writeFile(join(folder, 'source.json'), JSON.stringify(readAnew));
  assert.equal(codeOf(await approveStory(folder, 1)), 'approved');
});
