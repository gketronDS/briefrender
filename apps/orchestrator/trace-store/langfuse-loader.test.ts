import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTraceFile } from './langfuse-loader.ts';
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
  for (const status of [408, 429, 500, 502, 503, 504]) {
    const outcome = await loadWithAnswer(status);
    assert.ok(outcome.kind === 'try-later' && outcome.cause === 'unavailable', String(status));
    assert.equal(outcome.mayBeTheFile, status >= 500);
  }
  for (const [status, body] of [[401, '{}'], [403, '{}'], [404, '{}'], [302, '{}'], [204, null], [200, ''], [200, '<p>Another program</p>']] as const) {
    const outcome = await loadWithAnswer(status, body);
    assert.ok(outcome.kind === 'try-later' && outcome.cause === 'misconfigured', String(status));
  }
});

test('a server that is off is a sentence without the reason fetch gives', async () => {
  const outcome = await loadTraceFile(traceFileBytes(), SETTINGS, async () => Promise.reject(new Error('Basic secret')));
  assert.deepEqual(outcome, { kind: 'try-later', cause: 'unavailable', mayBeTheFile: true, message: 'Langfuse at http://localhost:3000 could not be reached or did not answer.' });
});

test('anything that is not OTLP JSON is never posted', async () => {
  const neverSend = async () => assert.fail('nothing may be posted');
  const texts = ['', 'null', '[]', '{}', '{"resourceSpans":[]}', '{"resourceSpans":{}}', '{"resourceSpans":[{"scopeSpans":[{"spans":[{"name":"x"}]}]}]}', '['.repeat(1_000_000)];
  for (const content of [...texts.map((text) => Buffer.from(text)), Buffer.from([0xff, 0xfe]), Buffer.concat([Buffer.from('\ufeff'), traceFileBytes()])]) {
    assert.deepEqual(await loadTraceFile(content, SETTINGS, neverSend), { kind: 'not-a-trace-file' }, content.toString().slice(0, 40));
  }
});
