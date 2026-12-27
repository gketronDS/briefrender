import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { commitNotFound } from './github-errors.ts';
import { createGitHubClient } from './github-client.ts';
import type { GitHubClientOptions } from './github-client.ts';
import { API_ROOT, createFakeGitHub } from './testing/fake-github.ts';
import type { FakeReply } from './testing/fake-github.ts';

const REPOSITORY = { owner: 'example-org', name: 'example-repo' };
const TOKEN = 'test-token-not-real';

function clientFor(reply: FakeReply, options: Partial<GitHubClientOptions> = {}) {
  const github = createFakeGitHub(() => reply);
  return { github, client: createGitHubClient({ repository: REPOSITORY, fetch: github.fetch, token: TOKEN, ...options }) };
}

async function refusal(reply: FakeReply, options: Partial<GitHubClientOptions> = {}): Promise<{ code: string; message: string }> {
  const { client } = clientFor(reply, options);
  try {
    await client.get('/pulls');
  } catch (error) {
    const { code, message } = error as { code: string; message: string };
    assert.ok(!message.includes(TOKEN), message);
    return { code, message };
  }
  return assert.fail('the request was not refused');
}

test('sends the headers GitHub needs, to the repository, and follows no redirect', async () => {
  const { github, client } = clientFor({ json: { default_branch: 'main' } });
  assert.deepEqual(await client.get(''), { default_branch: 'main' });
  const [request] = github.requests;
  assert.ok(request !== undefined);
  assert.equal(request.url, API_ROOT);
  assert.equal(request.headers.get('accept'), 'application/vnd.github+json');
  assert.equal(request.headers.get('x-github-api-version'), '2022-11-28');
  assert.equal(request.headers.get('user-agent'), 'briefrender');
  assert.equal(request.headers.get('authorization'), `Bearer ${TOKEN}`);
  assert.equal(request.redirect, 'manual');
  assert.equal(client.requestCount(), 1);
});

test('without a token there is no Authorization header', async () => {
  const { github, client } = clientFor({ json: [] }, { token: null });
  await client.get('/pulls');
  assert.equal(github.requests[0]?.headers.has('authorization'), false);
});

test('refuses a repository name that could change the path, before sending', () => {
  const { github } = clientFor({});
  for (const name of ['..', 'a/b', 'a?b', '%2e%2e']) {
    assert.throws(() => createGitHubClient({ repository: { owner: 'example-org', name }, fetch: github.fetch, token: null }));
  }
  assert.equal(github.requests.length, 0);
});

test('a refused status, a page of HTML and an empty body are each one typed refusal', async () => {
  assert.equal((await refusal({ status: 401 })).code, 'token_rejected');
  assert.equal((await refusal({ status: 301, headers: { location: 'https://example.com/' } })).code, 'repository_moved');
  assert.equal((await refusal({ status: 502, body: '<html>' })).code, 'github_unavailable');
  for (const body of ['<html>hello</html>', '']) {
    assert.deepEqual(await refusal({ body }), { code: 'unexpected_reply', message: "GitHub's reply about example-org/example-repo cannot be used: it is not valid JSON." });
  }
});

test('a short block that only the message tells is not taken for a missing permission', async () => {
  const saying = (message: unknown) => refusal({ status: 403, headers: { 'x-ratelimit-remaining': '4000' }, json: { message } });
  assert.equal((await saying('You have exceeded a secondary rate limit. Please wait a few minutes before you try again.')).code, 'blocked_for_now');
  assert.equal((await saying('You have triggered an abuse detection mechanism.')).code, 'blocked_for_now');
  assert.equal((await saying('Resource not accessible by personal access token')).code, 'access_refused');
  assert.equal((await saying(7)).code, 'access_refused');
  assert.equal((await refusal({ status: 403, body: 'secondary rate limit '.repeat(10_000) })).code, 'access_refused');
});

test('a 404 can be given its own meaning', async () => {
  const { client } = clientFor({ status: 404 });
  await assert.rejects(client.get('/commits/x', commitNotFound(REPOSITORY, 'x')), { code: 'commit_not_found' });
});

test('an endless reply is cut off at the size limit', async () => {
  const endless = new ReadableStream({ pull: (controller) => controller.enqueue(new Uint8Array(1_000_000)) });
  assert.equal((await refusal({ body: endless })).code, 'reply_too_large');
});

test('a failure to connect is one sentence without the cause', async () => {
  const failing = async () => {
    throw new TypeError(`fetch failed: Bearer ${TOKEN}`);
  };
  assert.equal((await refusal({}, { fetch: failing as typeof fetch })).code, 'network_error');
});

const neverAnswers = (() => new Promise(() => {})) as unknown as typeof fetch;

test('a request with no answer, or a body that stalls, ends at the request limit', async () => {
  const limits = { requestTimeoutMs: 20, totalTimeMs: 60_000 };
  assert.equal((await refusal({}, { fetch: neverAnswers, limits })).code, 'request_timed_out');
  assert.equal((await refusal({ body: new ReadableStream() }, { limits })).code, 'request_timed_out');
});

test('the time limit for the whole collection ends a request early and stops the next one', async () => {
  const { github, client } = clientFor({ body: new ReadableStream() }, { limits: { requestTimeoutMs: 60_000, totalTimeMs: 20 } });
  await assert.rejects(client.get('/pulls'), { code: 'took_too_long' });
  // Node's timers can fire a fraction of a millisecond early, so let the deadline really pass.
  await setTimeout(10);
  await assert.rejects(client.get('/pulls'), { code: 'took_too_long' });
  assert.equal(github.requests.length, 1);
});

test('stop ends the requests in flight and refuses later ones', async () => {
  const { github, client } = clientFor({ body: new ReadableStream() });
  const inFlight = assert.rejects(client.get('/pulls'), { code: 'network_error' });
  client.stop();
  await inFlight;
  await assert.rejects(client.get('/pulls'), { code: 'network_error' });
  assert.equal(github.requests.length, 1);
});

test('a collection that needs more requests than GitHub still allows is refused before they are sent', async () => {
  const { client } = clientFor({ json: [], headers: { 'x-ratelimit-remaining': '58', 'x-ratelimit-reset': '1775052300' } }, { token: null });
  client.planRequests(1); // Nothing is known before the first reply.
  await client.get('/pulls');
  client.planRequests(58);
  assert.throws(() => client.planRequests(2), { code: 'allowance_too_small', message: /can need up to 60 requests, but GitHub allows only 58 more until 2026-04-01 14:05 UTC/ });
});

test('a request found to be needed later is counted with the ones still planned', async () => {
  let remaining = 10;
  const github = createFakeGitHub(() => ({ json: [], headers: { 'x-ratelimit-remaining': String((remaining -= 1)) } }));
  const client = createGitHubClient({ repository: REPOSITORY, fetch: github.fetch, token: TOKEN });
  await client.get('/pulls');
  client.planRequests(8);
  await client.get('/pulls'); // 7 still planned, 8 left.
  client.planRequests(1);
  assert.throws(() => client.planRequests(1), { code: 'allowance_too_small', message: /up to 9 requests, but GitHub allows only 8 more/ });
});

// The next three use the limits the command really runs with.
test('by default a reply may be 5 MB and no larger', async () => {
  const jsonOf = (bytes: number) => `"${'x'.repeat(bytes - 2)}"`;
  assert.equal(String(await clientFor({ body: jsonOf(5_000_000) }).client.get('/pulls')).length, 4_999_998);
  assert.equal((await refusal({ body: jsonOf(5_000_001) })).code, 'reply_too_large');
});

test('by default a request may take 20 seconds and no longer', async (t) => {
  // Keeps the one timer the client starts, so the test can let it end at once.
  const timers: { end: () => void; delayMs: number }[] = [];
  t.mock.method(globalThis, 'setTimeout', (end: () => void, delayMs: number) => timers.push({ end, delayMs }));
  const { client } = clientFor({}, { fetch: neverAnswers });
  const request = assert.rejects(client.get('/pulls'), { code: 'request_timed_out', message: /within 20 seconds/ });
  assert.deepEqual(timers.map((timer) => timer.delayMs), [20_000]);
  timers[0]?.end();
  await request;
});

test('by default a collection may take 5 minutes and no longer', async (t) => {
  let now = 1_000;
  t.mock.method(performance, 'now', () => now);
  const { github, client } = clientFor({ json: [] });
  now += 290_000;
  await client.get('/pulls');
  now += 10_000;
  await assert.rejects(client.get('/pulls'), { code: 'took_too_long', message: /longer than 5 minutes/ });
  assert.equal(github.requests.length, 1);
});
