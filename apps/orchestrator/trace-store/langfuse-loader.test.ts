import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { loadTraceFile, serverAnswers } from './langfuse-loader.ts';
import type { LoadOutcome } from './langfuse-loader.ts';
import { traceFileBytes } from './testing/trace-files.ts';

const SETTINGS = { baseUrl: 'http://localhost:3000', publicKey: 'public-not-real', secretKey: 'secret-not-real', includeContent: false };

const loadWithAnswer = (status: number, body: string | null = '{}'): Promise<LoadOutcome> =>
  loadTraceFile(traceFileBytes(), SETTINGS, async () => new Response(body, { status }));

test('the file is posted unchanged to the Langfuse address, with its headers and without following redirects', async () => {
  const bytes = Buffer.from(`${Buffer.from(traceFileBytes()).toString()}  \n`);
  const sent: { url: string; init: RequestInit }[] = [];
  const outcome = await loadTraceFile(bytes, SETTINGS, async (url, init) => {
    sent.push({ url: String(url), init: init ?? {} });
    return new Response('{}');
  });
  assert.deepEqual(outcome, { kind: 'loaded' });
  assert.equal(sent.length, 1);
  const { url, init } = sent[0]!;
  const headers = new Headers(init.headers);
  assert.equal(url, 'http://localhost:3000/api/public/otel/v1/traces');
  assert.deepEqual(init.body, bytes);
  assert.equal(init.redirect, 'manual');
  assert.equal(headers.get('x-langfuse-ingestion-version'), '4');
  assert.equal(headers.get('authorization'), `Basic ${Buffer.from('public-not-real:secret-not-real').toString('base64')}`);
});

test('only an answer about this one file marks it as rejected', async () => {
  for (const status of [400, 413, 422]) {
    assert.deepEqual(await loadWithAnswer(status), { kind: 'rejected', reason: `HTTP ${status}` });
  }
  assert.deepEqual(await loadWithAnswer(200, '{"partialSuccess":{"rejectedSpans":"1"}}'), { kind: 'rejected', reason: '1 of its 2 records' });
  // A proxy says these two when the server behind it did not answer. It may have taken the file.
  for (const status of [502, 504]) {
    assert.equal((await loadWithAnswer(status)).kind, 'no-answer', String(status));
  }
  for (const status of [408, 429, 500, 503]) {
    const outcome = await loadWithAnswer(status);
    assert.ok(outcome.kind === 'try-later' && outcome.cause === 'unavailable', String(status));
    assert.equal(outcome.mayBeTheFile, status >= 500);
  }
  for (const [status, body] of [[401, '{}'], [403, '{}'], [404, '{}'], [302, '{}'], [204, null], [200, ''], [200, '<p>Another program</p>']] as const) {
    const outcome = await loadWithAnswer(status, body);
    assert.ok(outcome.kind === 'try-later' && outcome.cause === 'misconfigured', String(status));
  }
});

const NO_ANSWER_MESSAGE = 'Langfuse at http://localhost:3000 could not be reached or did not answer.';

test('an unknown failure may have come after the file arrived, and is a sentence without the reason fetch gives', async () => {
  const outcome = await loadTraceFile(traceFileBytes(), SETTINGS, async () => Promise.reject(new Error('Basic secret')));
  assert.deepEqual(outcome, { kind: 'no-answer', message: NO_ANSWER_MESSAGE });
});

test('through the real fetch, "never connected" is told from "sent, but no answer"', async (t) => {
  let postCount = 0;
  const server = createServer(async (request) => {
    await request.toArray();
    postCount += 1;
    request.socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const load = (baseUrl: string) => loadTraceFile(traceFileBytes(), { ...SETTINGS, baseUrl }, fetch);

  assert.equal((await load(`http://127.0.0.1:${port}`)).kind, 'no-answer');
  assert.equal(postCount, 1);
  server.close();
  await once(server, 'close');
  // localhost can stand for two addresses, which fetch reports in another way than one.
  for (const host of ['127.0.0.1', 'localhost']) {
    const baseUrl = `http://${host}:${port}`;
    const message = `Langfuse at ${baseUrl} could not be reached or did not answer.`;
    assert.deepEqual(await load(baseUrl), { kind: 'try-later', cause: 'unavailable', mayBeTheFile: false, message });
  }
});

test('a server counts as answering unless it says nothing or reports trouble of its own', async () => {
  const answers = (answer: () => Promise<Response>) => serverAnswers(SETTINGS, answer);
  assert.equal(await answers(async () => new Response('{}')), true);
  assert.equal(await answers(async () => new Response('', { status: 404 })), true);
  assert.equal(await answers(async () => new Response('', { status: 502 })), false);
  assert.equal(await answers(async () => Promise.reject(new Error('off'))), false);
});

test('anything that is not OTLP JSON is never posted', async () => {
  const neverSend = async () => assert.fail('nothing may be posted');
  const texts = ['', 'null', '[]', '{}', '{"resourceSpans":[]}', '{"resourceSpans":{}}', '{"resourceSpans":[{"scopeSpans":[{"spans":[{"name":"x"}]}]}]}', '['.repeat(1_000_000)];
  for (const content of [...texts.map((text) => Buffer.from(text)), Buffer.from([0xff, 0xfe]), Buffer.concat([Buffer.from('\ufeff'), traceFileBytes()])]) {
    assert.deepEqual(await loadTraceFile(content, SETTINGS, neverSend), { kind: 'not-a-trace-file' }, content.toString().slice(0, 40));
  }
});
