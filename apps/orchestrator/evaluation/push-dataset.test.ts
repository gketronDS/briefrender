// The push is tested against a fake server on this machine only. No real Langfuse server has
// received these requests; the library's own client is used to check their addresses and fields.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { LangfuseAPIClient } from '@langfuse/core';
import type { LangfuseSettings } from '../gateway/langfuse-setup.ts';
import { DatasetManifestSchema } from './case-schema.ts';
import { datasetItem, pushDataset } from './push-dataset.ts';
import { startFakeLangfuse } from './testing/fake-langfuse.ts';
import type { FakeAnswer, ReceivedRequest } from './testing/fake-langfuse.ts';
import { sampleCase, sampleManifest } from './testing/sample-dataset.ts';

const SECRET_KEY = 'sk-lf-made-up';

function sampleOf(ids: string[]) {
  return { manifest: DatasetManifestSchema.parse(sampleManifest(ids)), cases: ids.map((id) => sampleCase(id)) };
}

async function startServer(t: TestContext, override?: (request: ReceivedRequest) => FakeAnswer | null) {
  const server = await startFakeLangfuse(override);
  t.after(() => server.close());
  const settings: LangfuseSettings = { baseUrl: server.baseUrl, publicKey: 'pk-lf-made-up', secretKey: SECRET_KEY, includeContent: false };
  return { server, settings };
}

test('each case becomes one item with its request, its expected outcome and its labels', async (t) => {
  const { server, settings } = await startServer(t);
  const dataset = sampleOf(['a', 'b']);
  assert.deepEqual(await pushDataset(dataset, settings, fetch), { status: 'pushed', count: 2 });

  assert.deepEqual([...server.datasets.keys()], ['sample-dataset']);
  assert.deepEqual([...server.items.keys()], ['sample-dataset:a', 'sample-dataset:b']);
  const [evaluationCase] = dataset.cases;
  assert.deepEqual(server.items.get('sample-dataset:a'), {
    datasetName: 'sample-dataset',
    id: 'sample-dataset:a',
    input: {
      brief: evaluationCase!.brief,
      request: { title: evaluationCase!.title, intended_viewer: evaluationCase!.intended_viewer, takeaway: evaluationCase!.takeaway },
    },
    expectedOutput: evaluationCase!.expected,
    metadata: { split: 'development', family: 'sample-family', difficulty: 'medium', purpose: 'honesty', tags: ['limitation'], version: 1 },
  });
});

test('pushing twice changes the items in place and makes no second dataset', async (t) => {
  const { server, settings } = await startServer(t);
  await pushDataset(sampleOf(['a']), settings, fetch);
  const changed = sampleOf(['a']);
  changed.cases[0]!.version = 2;
  await pushDataset(changed, settings, fetch);
  assert.equal(server.items.size, 1);
  assert.deepEqual((server.items.get('sample-dataset:a')?.metadata as { version: number }).version, 2);
  const madeDatasets = server.received.filter(({ method, path }) => method === 'POST' && path.endsWith('/datasets'));
  assert.equal(madeDatasets.length, 1);
});

test('the requests are the ones that the Langfuse library itself would send', async (t) => {
  const { server, settings } = await startServer(t);
  const dataset = sampleOf(['a']);
  await pushDataset(dataset, settings, fetch);
  const ours = server.received.splice(0);
  server.datasets.clear();

  const client = new LangfuseAPIClient({ environment: '', baseUrl: settings.baseUrl, username: settings.publicKey, password: settings.secretKey });
  await assert.rejects(async () => client.datasets.get('sample-dataset'));
  const { id, description } = dataset.manifest;
  await client.datasets.create({ name: id, description });
  await client.datasetItems.create(datasetItem(id, dataset.cases[0]!));
  assert.deepEqual(ours, server.received);
});

const failures: [name: string, answer: FakeAnswer, expected: RegExp][] = [
  ['the keys are wrong', { status: 401, body: `{"message":"${SECRET_KEY}"}` }, /did not accept the keys \(HTTP 401\)/],
  ['the server fails', { status: 500, body: SECRET_KEY }, /answered with HTTP 500/],
  ['the server sends the request elsewhere', { status: 307, headers: { location: 'http://127.0.0.1:1/' } }, /answered with HTTP 307/],
  ['another program answers', { status: 200, body: '<html>' }, /not the answer of a Langfuse server/],
  ['the answer names another item', { status: 200, body: '{"id":"x","name":"x"}' }, /not the answer of a Langfuse server/],
  ['the answer never ends', { status: 200, body: ' '.repeat(5_000_000) }, /not the answer of a Langfuse server/],
];

for (const [name, answer, expected] of failures) {
  test(`nothing counts as pushed when ${name}, and the sentence holds no key`, async (t) => {
    const { settings } = await startServer(t, () => answer);
    const outcome = await pushDataset(sampleOf(['a']), settings, fetch);
    assert.ok(outcome.status === 'failed');
    assert.equal(outcome.pushedCount, 0);
    assert.match(outcome.message, expected);
    assert.ok(!outcome.message.includes(SECRET_KEY) && !outcome.message.includes('\n'));
  });
}

test('a failure halfway says how many cases arrived', async (t) => {
  const { settings } = await startServer(t, ({ body }) => ((body as { id?: string } | null)?.id === 'sample-dataset:b' ? { status: 503 } : null));
  const outcome = await pushDataset(sampleOf(['a', 'b', 'c']), settings, fetch);
  assert.ok(outcome.status === 'failed');
  assert.equal(outcome.pushedCount, 1);
});

test('a server that cannot be reached is one plain sentence', async (t) => {
  const { server, settings } = await startServer(t);
  await server.close();
  const outcome = await pushDataset(sampleOf(['a']), settings, fetch);
  assert.ok(outcome.status === 'failed');
  assert.match(outcome.message, /could not be reached/);
});
