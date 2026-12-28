// What `plan` and `story` do when tracking is set up but the tracing libraries cannot be loaded, as
// after a broken installation. The import below breaks them for this whole file, which `node --test` runs
// in a process of its own. Only the free stand-in and a fake provider are used.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { readInputDeck } from '../../orchestrator/director/testing/reference-runs.ts';
import type { MessagesRequestBody } from '../../orchestrator/gateway/model-gateway.ts';
import { createFakeAnthropicFetch } from '../../orchestrator/gateway/testing/fake-anthropic.ts';
import type { FakeAnswer } from '../../orchestrator/gateway/testing/fake-anthropic.ts';
import '../../orchestrator/gateway/testing/refuse-langfuse.ts';
import { EXAMPLE_REQUEST, exampleMaterial, exampleReply, verdictsFor } from '../../orchestrator/story/testing/example-story.ts';
import { runCli } from './cli.ts';
import { EXPERIMENT_ATTEMPT_FILE, TRACE_WRITTEN_FILE } from './experiment-files.ts';
import { previewStory, proposeStory } from './story-folder.ts';

const TRACED = { LANGFUSE_PUBLIC_KEY: 'public-not-real', LANGFUSE_SECRET_KEY: 'secret-not-real' };
const PAID = { ANTHROPIC_API_KEY: 'test-key-not-real' };
const REAL = {
  experiment_id: '6f1c1f5e-0f0e-4f53-9d0c-0b7a1f6d2c11',
  variant: 'candidate',
  case_id: 'bakery:1',
  case_version: 1,
  case_sha256: 'ab'.repeat(32),
  attempt: 1,
  kind: 'real',
};
const REHEARSAL = { ...REAL, kind: 'rehearsal' };
const NOT_STARTED = 'Nothing was sent, because the recording of this run could not be started; installing the packages again with npm ci may help.';
const UNRECORDED_NOTE = 'The trace of this run is not recorded, because of an error in this program. The run itself is not affected.';

async function folderWith(t: TestContext, inputName: string, input: unknown, attempt: unknown): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-not-started-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, inputName), JSON.stringify(input));
  if (attempt !== null) {
    await writeFile(join(folder, EXPERIMENT_ATTEMPT_FILE), JSON.stringify(attempt));
  }
  return folder;
}

const storyFolder = (t: TestContext, attempt: unknown) => folderWith(t, 'source.json', exampleMaterial(), attempt);

function goodAnswer(body: MessagesRequestBody): FakeAnswer {
  const isCheck = body.messages[0].content[0].text.startsWith('You check the claims');
  const reply = isCheck ? verdictsFor(['title', 's1', 's1_1', 's2', 's2_1']) : exampleReply();
  return { text: JSON.stringify(reply), usage: { input_tokens: 1_000, output_tokens: 200 } };
}

async function paidStory(folder: string, tracking: Record<string, string>) {
  const preview = await previewStory(folder, EXAMPLE_REQUEST);
  const digest = preview.status === 'ready' ? preview.digest : assert.fail(preview.message);
  const { fetch, requests } = createFakeAnthropicFetch(goodAnswer);
  const result = await proposeStory(folder, EXAMPLE_REQUEST, { kind: 'paid', digest }, { env: { HOME: folder, ...PAID, ...tracking }, fetch });
  return { result, requestsSent: requests.length };
}

test('a real attempt of a story stops before any request', async (t) => {
  const folder = await storyFolder(t, REAL);
  const { result, requestsSent } = await paidStory(folder, TRACED);
  assert.equal(requestsSent, 0);
  assert.deepEqual(result, { status: 'refused', code: 'not_set_up', message: NOT_STARTED, cost: null });
  for (const name of ['story.json', 'story-cost.json', TRACE_WRITTEN_FILE]) {
    assert.ok(!existsSync(join(folder, name)), name);
  }
});

test('a real attempt of a story goes on unrecorded when tracking is off or not set up', async (t) => {
  for (const tracking of [{ ...TRACED, DO_NOT_TRACK: '1' }, {}]) {
    const { result, requestsSent } = await paidStory(await storyFolder(t, REAL), tracking);
    assert.equal(result.status, 'proposed', JSON.stringify(result));
    assert.equal(requestsSent, 2);
  }
});

test('an ordinary paid story and a rehearsal go on unrecorded, and say so', async (t) => {
  const { result: ordinary } = await paidStory(await storyFolder(t, null), TRACED);
  assert.ok(ordinary.status !== 'refused', JSON.stringify(ordinary));
  assert.deepEqual(ordinary.notes, [UNRECORDED_NOTE]);

  const folder = await storyFolder(t, REHEARSAL);
  const noRequest = createFakeAnthropicFetch(() => ({ status: 500 }));
  const rehearsal = await proposeStory(folder, EXAMPLE_REQUEST, { kind: 'stand_in' }, { env: { HOME: folder, ...TRACED }, fetch: noRequest.fetch });
  assert.ok(rehearsal.status !== 'refused', JSON.stringify(rehearsal));
  assert.deepEqual(rehearsal.notes, [UNRECORDED_NOTE]);
});

test('a plan stops with one sentence before any request, paid or not, with an attempt or without', async (t) => {
  const deck = await readInputDeck('charts');
  for (const [attempt, isPaid] of [[REAL, true], [null, true], [REHEARSAL, false], [null, false]] as const) {
    const folder = await folderWith(t, 'deck.json', deck, attempt);
    const { fetch, requests } = createFakeAnthropicFetch(() => ({ status: 400 }));
    const plan = async (...mode: string[]) => {
      let stdout = '';
      let stderr = '';
      const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
      const exitCode = await runCli(['plan', folder, ...mode], io, { env: { HOME: folder, ...TRACED, ...PAID }, fetch });
      return { exitCode, stdout, stderr };
    };
    const digest = /^Digest: ([0-9a-f]{64})$/m.exec((await plan('--preview')).stdout)?.[1] ?? assert.fail();
    const run = await (isPaid ? plan('--confirm-cost', digest) : plan('--stand-in'));
    assert.deepEqual(run, { exitCode: 1, stdout: '', stderr: `${NOT_STARTED}\n` });
    assert.equal(requests.length, 0);
    assert.ok(!existsSync(join(folder, 'plan.json')));
  }
});
