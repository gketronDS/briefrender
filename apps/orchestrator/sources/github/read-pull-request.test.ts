import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGitHubClient } from './github-client.ts';
import { parsePullRequestPage, readPullRequest } from './read-pull-request.ts';
import { createFakeGitHub } from './testing/fake-github.ts';
import { CLOSED_UNMERGED, HEAD_COMMIT, MERGE_COMMIT, OPEN, pullRequestReply } from './testing/sample-replies.ts';

const REPOSITORY = { owner: 'example-org', name: 'example-repo' };

function readOne(reply: unknown) {
  const [facts] = parsePullRequestPage([reply], REPOSITORY);
  assert.ok(facts !== undefined);
  return facts;
}

test('reads a merged pull request, without its description or any address from the reply', () => {
  assert.deepEqual(readOne(pullRequestReply(3)), {
    id: 'github:example-org/example-repo#3',
    number: 3,
    title: 'Change 3',
    url: 'https://github.com/example-org/example-repo/pull/3',
    state: 'merged',
    draft: false,
    created_at: '2026-03-10T09:00:00Z',
    updated_at: '2026-03-12T10:00:00Z',
    merged_at: '2026-03-12T10:00:00Z',
    closed_at: '2026-03-12T10:00:00Z',
    base_branch: 'main',
    head_commit: HEAD_COMMIT,
    merge_commit: MERGE_COMMIT,
    author_login: 'example-author',
    labels: ['ci'],
  });
});

test('an open or dropped pull request has no merge commit, although GitHub names a trial one', () => {
  const open = readOne(pullRequestReply(3, OPEN));
  assert.deepEqual([open.state, open.merge_commit], ['open', null]);
  const dropped = readOne(pullRequestReply(3, CLOSED_UNMERGED));
  assert.deepEqual([dropped.state, dropped.merge_commit], ['closed_unmerged', null]);
});

test('a deleted author is null and a missing draft field is false', () => {
  const facts = readOne(pullRequestReply(3, { user: null, draft: undefined }));
  assert.deepEqual([facts.author_login, facts.draft], [null, false]);
});

const hostile: [string, unknown, RegExp][] = [
  ['a million-character title', pullRequestReply(3, { title: 'x'.repeat(1_000_000) }), /"0\.title"/],
  ['a wrong type', pullRequestReply(3, { number: '3' }), /"0\.number"/],
  ['a missing field', pullRequestReply(3, { base: undefined }), /"0\.base"/],
  ['a commit id that is a path', pullRequestReply(3, { head: { sha: '../../user' } }), /"0\.head\.sha"/],
  ['an open pull request with a merge time', pullRequestReply(3, { state: 'open' }), /"0\.state"/],
  ['a closed pull request with no closing time', pullRequestReply(3, { closed_at: null }), /"0\.closed_at"/],
  ['something that is not an object', 'hello', /"0"/],
];
for (const [name, reply, field] of hostile) {
  test(`refuses ${name} in one short sentence`, () => {
    assert.throws(() => parsePullRequestPage([reply], REPOSITORY), (error: { code: string; message: string }) => {
      assert.equal(error.code, 'unexpected_reply');
      assert.match(error.message, field);
      assert.ok(error.message.length < 200, error.message);
      return true;
    });
  });
}

test('refuses a page that is not a list, or is longer than was asked for', () => {
  assert.throws(() => parsePullRequestPage({ message: 'hello' }, REPOSITORY), { code: 'unexpected_reply' });
  const longPage = Array.from({ length: 101 }, (_, index) => pullRequestReply(index + 1));
  assert.throws(() => parsePullRequestPage(longPage, REPOSITORY), { code: 'unexpected_reply' });
});

function clientAnswering(json: unknown, status = 200) {
  const github = createFakeGitHub(() => ({ json, status }));
  return { github, client: createGitHubClient({ repository: REPOSITORY, fetch: github.fetch, token: null }) };
}

test('reads one pull request by number, with its sizes', async () => {
  const { github, client } = clientAnswering(pullRequestReply(3, { merged: true, changed_files: 2, additions: 10, deletions: 1 }));
  const facts = await readPullRequest(client, 3);
  assert.deepEqual([facts.number, facts.changed_files, facts.additions, facts.deletions], [3, 2, 10, 1]);
  assert.deepEqual(github.requests.map((request) => request.path), ['/pulls/3']);
});

test('refuses a pull request that does not exist, or a reply about another one', async () => {
  await assert.rejects(readPullRequest(clientAnswering(null, 404).client, 3), { code: 'pull_request_not_found' });
  const other = clientAnswering(pullRequestReply(4, { changed_files: 2, additions: 10, deletions: 1 }));
  await assert.rejects(readPullRequest(other.client, 3), { code: 'unexpected_reply' });
});
