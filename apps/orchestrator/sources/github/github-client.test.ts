import assert from 'node:assert/strict';
import { test } from 'node:test';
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
