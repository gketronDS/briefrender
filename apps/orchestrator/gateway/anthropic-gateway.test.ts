import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as z from 'zod';
import { ANTHROPIC_BASE_URL_DEFAULT, createAnthropicGateway } from './anthropic-gateway.ts';
import { GatewayError, requestBody, type JsonRequest, type TextRequest } from './model-gateway.ts';
import { createFakeAnthropicFetch, type FakeAnswer } from './testing/fake-anthropic.ts';

const FAKE_BASE_URL = 'http://127.0.0.1:9/fake';
const FAKE_KEY = 'test-key-not-real';

const request: TextRequest = {
  stage: 'annotate',
  label: 'el_1_2',
  model: 'claude-haiku-5-5',
  maxTokens: 256,
  prompt: 'Describe this chart.',
};

const jsonRequest: JsonRequest<{ sentences: string[] }> = {
  ...request,
  stage: 'narration',
  label: 'scn_02',
  schemaName: 'narration',
  schema: z.object({ sentences: z.array(z.string()) }),
};

function gatewayAnswering(answer: FakeAnswer) {
  const fake = createFakeAnthropicFetch(() => answer);
  const gateway = createAnthropicGateway({ apiKey: FAKE_KEY, baseURL: FAKE_BASE_URL, fetch: fake.fetch });
  return { gateway, requests: fake.requests };
}

async function rejection(promise: Promise<unknown>): Promise<GatewayError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof GatewayError, `expected a GatewayError, got ${String(error)}`);
    return error;
  }
  assert.fail('expected the request to be rejected');
}

test('sends the body requestBody built to /v1/messages', async () => {
  const { gateway, requests } = gatewayAnswering({ text: 'A chart.' });

  await gateway.sendText(request);

  assert.equal(requests.length, 1);
  assert.ok(requests[0].url.endsWith('/v1/messages'));
  assert.deepEqual(requests[0].body, requestBody(request));
  // The installed SDK sends `apiKey` as a bearer token, as its declarations say.
  assert.equal(requests[0].headers.get('authorization'), `Bearer ${FAKE_KEY}`);
});

test('reads text and usage from the reply', async () => {
  const { gateway } = gatewayAnswering({
    text: 'A chart.',
    usage: { input_tokens: 120, output_tokens: 30 },
  });

  const reply = await gateway.sendText(request);

  assert.equal(reply.value, 'A chart.');
  assert.equal(reply.fromCache, false);
  assert.deepEqual(reply.usage, { inputTokens: 120, outputTokens: 30, cacheReadTokens: 0, cacheWriteTokens: 0 });
  assert.equal(gateway.name, 'anthropic');
});

test('a JSON reply is parsed and checked', async () => {
  const good = gatewayAnswering({ text: '{"sentences":["One.","Two."]}' });
  const reply = await good.gateway.sendJson(jsonRequest);
  assert.deepEqual(reply.value, { sentences: ['One.', 'Two.'] });
  assert.deepEqual(good.requests[0].body, requestBody(jsonRequest));

  const bad = gatewayAnswering({ text: '{"sentences":5}' });
  const error = await rejection(bad.gateway.sendJson(jsonRequest));
  assert.equal(error.code, 'invalid_reply');
});

test('a reply cut off at max_tokens is invalid_reply and says so', async () => {
  const { gateway } = gatewayAnswering({ text: '{"sentences":["Cut', stopReason: 'max_tokens' });

  const error = await rejection(gateway.sendJson(jsonRequest));

  assert.equal(error.code, 'invalid_reply');
  assert.match(error.message, /cut off at 256 tokens/);
  assert.match(error.message, /scn_02/);
});

test('a refusal is refused', async () => {
  const { gateway } = gatewayAnswering({ text: '', stopReason: 'refusal' });

  const error = await rejection(gateway.sendText(request));

  assert.equal(error.code, 'refused');
  assert.equal(error.requestLabel, 'el_1_2');
});

test('HTTP 529 is provider_error, says 529, and is sent once', async () => {
  const { gateway, requests } = gatewayAnswering({ status: 529 });

  const error = await rejection(gateway.sendText(request));

  assert.equal(error.code, 'provider_error');
  assert.match(error.message, /529/);
  assert.equal(requests.length, 1);
  assert.ok(error.cause !== undefined, 'the SDK error is kept as the cause');
});

test('a fetch that never answers is timeout', async () => {
  // This fetch does no I/O: it only waits until the SDK's own timeout aborts it.
  const waitsForAbort = (_input: string | URL | Request, init?: RequestInit): Promise<Response> =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
  const gateway = createAnthropicGateway({
    apiKey: FAKE_KEY,
    baseURL: FAKE_BASE_URL,
    fetch: waitsForAbort,
    timeoutMs: 50,
  });

  const error = await rejection(gateway.sendText(request));

  assert.equal(error.code, 'timeout');
  assert.match(error.message, /el_1_2/);
});

test('a fetch that fails is network_error', async () => {
  const failing = (): Promise<Response> => Promise.reject(new TypeError('fetch failed'));
  const gateway = createAnthropicGateway({ apiKey: FAKE_KEY, baseURL: FAKE_BASE_URL, fetch: failing });

  const error = await rejection(gateway.sendText(request));

  assert.equal(error.code, 'network_error');
});

test('an empty content list is invalid_reply', async () => {
  const fake = createFakeAnthropicFetch(() => ({ text: '', contentType: 'tool_use' }));
  const gateway = createAnthropicGateway({ apiKey: FAKE_KEY, baseURL: FAKE_BASE_URL, fetch: fake.fetch });

  const error = await rejection(gateway.sendText(request));

  assert.equal(error.code, 'invalid_reply');
});

test('ignores ANTHROPIC_BASE_URL in the environment', async (t) => {
  const savedValue = process.env.ANTHROPIC_BASE_URL;
  t.after(() => {
    if (savedValue === undefined) delete process.env.ANTHROPIC_BASE_URL;
    else process.env.ANTHROPIC_BASE_URL = savedValue;
  });
  process.env.ANTHROPIC_BASE_URL = 'http://example.invalid';
  const { gateway, requests } = gatewayAnswering({ text: 'ok' });

  await gateway.sendText(request);

  assert.ok(requests[0].url.startsWith(FAKE_BASE_URL), `sent to ${requests[0].url}`);
});

test("the default base URL is Anthropic's", () => {
  // Only the constant is checked. Nothing is sent.
  assert.equal(ANTHROPIC_BASE_URL_DEFAULT, 'https://api.anthropic.com');
});
