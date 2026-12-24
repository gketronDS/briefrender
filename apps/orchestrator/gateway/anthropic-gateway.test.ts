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

test('a first block that is not text is invalid_reply', async () => {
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

function fetchReturning(bodyText: string): typeof fetch {
  const answer = async (): Promise<Response> =>
    new Response(bodyText, { status: 200, headers: { 'content-type': 'application/json' } });
  return answer as typeof fetch;
}

function gatewayWithFetch(fakeFetch: typeof fetch) {
  return createAnthropicGateway({ apiKey: FAKE_KEY, baseURL: FAKE_BASE_URL, fetch: fakeFetch });
}

test('an empty content list is invalid_reply', async () => {
  const reply = { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
  const gateway = gatewayWithFetch(fetchReturning(JSON.stringify(reply)));

  const error = await rejection(gateway.sendText(request));

  assert.equal(error.code, 'invalid_reply');
  assert.equal(error.requestLabel, 'el_1_2');
});

test('a 200 whose body is not JSON is invalid_reply and names the request', async () => {
  const gateway = gatewayWithFetch(fetchReturning('SECRET-BODY <html>not json'));

  const error = await rejection(gateway.sendText(request));

  assert.equal(error.code, 'invalid_reply');
  assert.match(error.message, /el_1_2/);
  assert.doesNotMatch(error.message, /SECRET-BODY/);
  assert.ok(error.cause !== undefined);
});

test('a reply without usage is invalid_reply', async () => {
  const reply = { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn', stop_sequence: null };
  const gateway = gatewayWithFetch(fetchReturning(JSON.stringify(reply)));

  const error = await rejection(gateway.sendText(request));

  assert.equal(error.code, 'invalid_reply');
  assert.match(error.message, /el_1_2/);
});

test('a fetch that throws a plain Error is network_error (the SDK reports it as a connection error)', async () => {
  const boom = (): Promise<Response> => Promise.reject(new Error('boom'));
  const gateway = gatewayWithFetch(boom as typeof fetch);

  const error = await rejection(gateway.sendText(request));

  assert.equal(error.code, 'network_error');
  assert.match(error.message, /el_1_2/);
  assert.ok(error.cause !== undefined);
});

test('an unexpected error from fetch is provider_error with the request label', async () => {
  // Not a Response: the SDK fails on it with a TypeError, which is not one of its own errors.
  const notAResponse = async () => ({});
  const gateway = gatewayWithFetch(notAResponse as unknown as typeof fetch);

  const error = await rejection(gateway.sendText(request));

  assert.equal(error.code, 'provider_error');
  assert.match(error.message, /el_1_2/);
  assert.ok(error.cause instanceof TypeError);
});

test('the environment cannot replace the key or add headers beyond what the SDK merges', async (t) => {
  const names = ['ANTHROPIC_CUSTOM_HEADERS', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'] as const;
  const saved = names.map((name) => process.env[name]);
  t.after(() => {
    names.forEach((name, index) => {
      const value = saved[index];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
  });
  process.env.ANTHROPIC_CUSTOM_HEADERS = 'Authorization: Bearer env-custom-header-FAKE\nX-Probe: from-env';
  process.env.ANTHROPIC_AUTH_TOKEN = 'env-auth-token-FAKE';
  process.env.ANTHROPIC_API_KEY = 'env-api-key-FAKE';
  const { gateway, requests } = gatewayAnswering({ text: 'ok' });

  await gateway.sendText(request);

  assert.equal(requests[0].headers.get('authorization'), `Bearer ${FAKE_KEY}`);
  // The SDK reads ANTHROPIC_CUSTOM_HEADERS itself and offers no option to
  // leave it out, so other headers from it still reach the request. The
  // command refuses to run while that variable is set (a later task).
  assert.equal(requests[0].headers.get('x-probe'), 'from-env');
});

test('ANTHROPIC_LOG=debug prints nothing', async (t) => {
  const saved = process.env.ANTHROPIC_LOG;
  const methods = ['log', 'debug', 'info', 'warn', 'error'] as const;
  const printed: string[] = [];
  for (const method of methods) {
    t.mock.method(console, method, (...args: unknown[]) => {
      printed.push(`${method}: ${args.map(String).join(' ')}`);
    });
  }
  t.after(() => {
    if (saved === undefined) delete process.env.ANTHROPIC_LOG;
    else process.env.ANTHROPIC_LOG = saved;
  });
  process.env.ANTHROPIC_LOG = 'debug';
  const { gateway } = gatewayAnswering({ text: 'ok' });

  await gateway.sendText(request);

  assert.deepEqual(printed, []);
});

test('a base URL that is empty or not http(s) is refused at construction', () => {
  const make = (baseURL: string) => () =>
    createAnthropicGateway({ apiKey: FAKE_KEY, baseURL, fetch: createFakeAnthropicFetch(() => ({ text: '' })).fetch });
  assert.throws(make(''), /base URL/);
  assert.throws(make('ftp://127.0.0.1:9'), /base URL/);
  assert.throws(make('127.0.0.1:9'), /base URL/);
});

// A failure after a message arrived has been billed, so the error carries the usage.
const BILLED_USAGE = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };

test('a reply cut off at max_tokens carries its usage', async () => {
  const { gateway } = gatewayAnswering({ text: '{"sentences":["Cut', stopReason: 'max_tokens' });
  const error = await rejection(gateway.sendJson(jsonRequest));
  assert.deepEqual(error.usage, BILLED_USAGE);
});

test('a refusal carries its usage', async () => {
  const { gateway } = gatewayAnswering({ text: '', stopReason: 'refusal' });
  const error = await rejection(gateway.sendText(request));
  assert.deepEqual(error.usage, BILLED_USAGE);
});

test('a first block that is not text carries its usage', async () => {
  const fake = createFakeAnthropicFetch(() => ({ text: '', contentType: 'tool_use' }));
  const gateway = createAnthropicGateway({ apiKey: FAKE_KEY, baseURL: FAKE_BASE_URL, fetch: fake.fetch });
  const error = await rejection(gateway.sendText(request));
  assert.deepEqual(error.usage, BILLED_USAGE);
});

test('a JSON reply that cannot be parsed or fails the schema carries its usage', async () => {
  const notJson = gatewayAnswering({ text: 'not json at all' });
  const notJsonError = await rejection(notJson.gateway.sendJson(jsonRequest));
  assert.equal(notJsonError.code, 'invalid_reply');
  assert.equal(notJsonError.requestLabel, 'scn_02');
  assert.deepEqual(notJsonError.usage, BILLED_USAGE);

  const wrongShape = gatewayAnswering({ text: '{"sentences":5}' });
  const wrongShapeError = await rejection(wrongShape.gateway.sendJson(jsonRequest));
  assert.equal(wrongShapeError.code, 'invalid_reply');
  assert.deepEqual(wrongShapeError.usage, BILLED_USAGE);
});

test('failures with no usable message carry no usage', async () => {
  const httpError = await rejection(gatewayAnswering({ status: 529 }).gateway.sendText(request));
  assert.equal(httpError.usage, null);

  const failing = (): Promise<Response> => Promise.reject(new TypeError('fetch failed'));
  const gateway = createAnthropicGateway({ apiKey: FAKE_KEY, baseURL: FAKE_BASE_URL, fetch: failing });
  const networkError = await rejection(gateway.sendText(request));
  assert.equal(networkError.usage, null);
});

// A fetch that answers with raw JSON text, so a test can write numbers
// (1e400) or types that JSON.stringify of a JavaScript object cannot.
function gatewayAnsweringWithUsageJson(usageJson: string) {
  const rawMessage =
    '{"id":"msg_fake","type":"message","role":"assistant","model":"claude-haiku-5-5",' +
    '"content":[{"type":"text","text":"A chart."}],"stop_reason":"end_turn","stop_sequence":null,' +
    `"usage":${usageJson}}`;
  const rawFetch = async (): Promise<Response> =>
    new Response(rawMessage, { status: 200, headers: { 'content-type': 'application/json' } });
  return createAnthropicGateway({ apiKey: FAKE_KEY, baseURL: FAKE_BASE_URL, fetch: rawFetch as typeof fetch });
}

test('a reply whose token counts are not usable numbers is invalid_reply without usage', async () => {
  const unusableUsages = [
    '{"input_tokens":1e400,"output_tokens":5}', // parses to Infinity
    '{"input_tokens":10,"output_tokens":-5}',
    '{"input_tokens":10,"output_tokens":1.5}',
    '{"input_tokens":10,"output_tokens":5,"cache_read_input_tokens":"12"}',
    '{"input_tokens":10,"output_tokens":5,"cache_creation_input_tokens":-1}',
  ];
  for (const usageJson of unusableUsages) {
    const error = await rejection(gatewayAnsweringWithUsageJson(usageJson).sendText(request));
    assert.equal(error.code, 'invalid_reply', usageJson);
    assert.match(error.message, /token counts are not usable numbers/);
    assert.equal(error.usage, null, usageJson);
  }
});

test('absent or null cache counts mean 0', async () => {
  const absent = await gatewayAnsweringWithUsageJson('{"input_tokens":10,"output_tokens":5}').sendText(request);
  assert.deepEqual(absent.usage, BILLED_USAGE);
  const nulls = await gatewayAnsweringWithUsageJson(
    '{"input_tokens":10,"output_tokens":5,"cache_read_input_tokens":null,"cache_creation_input_tokens":null}',
  ).sendText(request);
  assert.deepEqual(nulls.usage, BILLED_USAGE);
});
