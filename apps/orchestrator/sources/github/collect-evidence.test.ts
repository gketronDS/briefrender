import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectRepositoryEvidence } from './collect-evidence.ts';
import type { EvidenceRequest } from './collect-evidence.ts';
import { createGitHubClient } from './github-client.ts';
import { createFakeGitHub } from './testing/fake-github.ts';
import type { FakeReply } from './testing/fake-github.ts';
import { HEAD_COMMIT, MERGE_COMMIT, OPEN, pullRequestReply } from './testing/sample-replies.ts';

const NEWEST: EvidenceRequest['selection'] = { kind: 'newest', count: 30 };
const SIZES = { changed_files: 2, additions: 10, deletions: 1 };

// Answers for a repository with the given pull requests, each with one passed check run.
function collect(pullRequests: Record<string, unknown>[], request: Partial<EvidenceRequest> = {}, overrides: Record<string, FakeReply> = {}) {
  const github = createFakeGitHub((path): FakeReply => {
    const override = overrides[path];
    if (override !== undefined) return override;
    if (path === '') return { json: { full_name: 'example-org/example-repo', default_branch: 'main', private: false } };
    if (path.startsWith('/pulls?')) return { json: path.endsWith('&page=1') ? pullRequests : [] };
    const byNumber = pullRequests.find((reply) => path === `/pulls/${String(reply.number)}`);
    if (byNumber !== undefined) return { json: { ...byNumber, ...SIZES } };
    if (path.includes('/check-runs')) return { json: { total_count: 1, check_runs: [{ id: 1, name: 'test', status: 'completed', conclusion: 'success' }] } };
    if (path.startsWith('/compare/')) return { json: { status: 'diverged' } };
    if (path.includes('/status')) return { json: { state: 'pending', total_count: 0, statuses: [] } };
    return { status: 404 };
  });
  const client = createGitHubClient({ repository: { owner: 'example-org', name: 'example-repo' }, fetch: github.fetch, token: null });
  const evidence = collectRepositoryEvidence(client, { selection: NEWEST, sizes: false, now: () => new Date('2026-04-01T08:00:00Z'), ...request });
  return { evidence, github, paths: () => github.requests.map((sent) => sent.path) };
}

test('collects the pull requests sorted by number, each with its checks', async () => {
  const run = collect([pullRequestReply(12), pullRequestReply(3, OPEN)]);
  const evidence = await run.evidence;
  assert.equal(evidence.collected_at, '2026-04-01T08:00:00.000Z');
  assert.deepEqual(evidence.repository, { host: 'github.com', owner: 'example-org', name: 'example-repo', default_branch: 'main' });
  assert.deepEqual([evidence.selection, evidence.complete, evidence.incomplete_reason], [NEWEST, true, null]);
  assert.deepEqual(evidence.pull_requests.map((pullRequest) => [pullRequest.id, pullRequest.url, pullRequest.state]), [
    ['github:example-org/example-repo#3', 'https://github.com/example-org/example-repo/pull/3', 'open'],
    ['github:example-org/example-repo#12', 'https://github.com/example-org/example-repo/pull/12', 'merged'],
  ]);
  assert.deepEqual(evidence.pull_requests[1]?.checks, {
    merge_commit: { commit: MERGE_COMMIT, summary: 'passed', runs: [{ name: 'test', outcome: 'success' }] },
    head_commit: { commit: HEAD_COMMIT, summary: 'passed', runs: [{ name: 'test', outcome: 'success' }] },
  });
  assert.ok(!('additions' in (evidence.pull_requests[1] ?? {})));
  assert.ok(run.paths().every((path) => !/^\/pulls\/\d/.test(path)));
});

test('the file says when it holds only the newest pull requests', async () => {
  const selection = { kind: 'newest', count: 2 } as const;
  const evidence = await collect([1, 2, 3].map((number) => pullRequestReply(number)), { selection }).evidence;
  assert.deepEqual([evidence.selection, evidence.complete, evidence.incomplete_reason], [selection, false, 'newest_limit']);
});

test('sizes come from one more request for each pull request', async () => {
  const run = collect([pullRequestReply(3)], { sizes: true });
  const { changed_files, additions, deletions } = (await run.evidence).pull_requests[0] ?? {};
  assert.deepEqual({ changed_files, additions, deletions }, SIZES);
  assert.equal(run.paths().filter((path) => path === '/pulls/3').length, 1);
});

test('named pull requests are read one by one, without the list, and with their sizes', async () => {
  const run = collect([pullRequestReply(12), pullRequestReply(3)], { selection: { kind: 'numbers', numbers: [12, 3] } });
  const evidence = await run.evidence;
  assert.deepEqual(evidence.pull_requests.map((pullRequest) => [pullRequest.number, pullRequest.additions]), [[3, 10], [12, 10]]);
  assert.deepEqual([evidence.selection, evidence.complete], [{ kind: 'numbers', numbers: [3, 12] }, true]);
  assert.ok(run.paths().every((path) => !path.startsWith('/pulls?')));
});

test('uses the name as GitHub writes it, and refuses a reply about another repository', async () => {
  const named = (full_name: string) => ({ '': { json: { full_name, default_branch: 'main' } } });
  const evidence = await collect([pullRequestReply(3)], {}, named('Example-Org/Example-Repo')).evidence;
  assert.equal(evidence.pull_requests[0]?.id, 'github:Example-Org/Example-Repo#3');
  await assert.rejects(collect([], {}, named('example-org/other')).evidence, { code: 'unexpected_reply' });
});

test('refuses a repository whose default branch cannot go into a request path', async () => {
  const run = collect([], {}, { '': { json: { full_name: 'example-org/example-repo', default_branch: 'main?x=\u202e' } } });
  await assert.rejects(run.evidence, { code: 'default_branch_unusable', message: /^The default branch of example-org\/example-repo has a name this command cannot use/ });
  assert.equal(run.paths().length, 1);
});

test('records whether each merged change reached the default branch', async () => {
  const elsewhere = pullRequestReply(4, { base: { ref: 'feature/part-1' } });
  const run = collect([pullRequestReply(3), elsewhere, pullRequestReply(5, OPEN)]);
  assert.deepEqual((await run.evidence).pull_requests.map((pullRequest) => pullRequest.reached_default_branch), [true, false, null]);
  assert.equal(run.paths().filter((path) => path.startsWith('/compare/')).length, 1);
  const named = collect([elsewhere], { selection: { kind: 'numbers', numbers: [4] } });
  assert.equal((await named.evidence).pull_requests[0]?.reached_default_branch, false);
});

test('has at most four requests in flight', async () => {
  const run = collect(Array.from({ length: 12 }, (_, index) => pullRequestReply(index + 1)));
  await run.evidence;
  assert.equal(run.github.concurrency.most, 4);
});

test('one failure ends the collection and nothing more is sent', async () => {
  const replies = Array.from({ length: 30 }, (_, index) => pullRequestReply(index + 1));
  const run = collect(replies, { selection: { kind: 'numbers', numbers: replies.map((_, index) => index + 1) } }, { '/pulls/2': { status: 502 } });
  await assert.rejects(run.evidence, { code: 'github_unavailable' });
  const sentAtFailure = run.paths().length;
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(run.paths().length, sentAtFailure);
  assert.ok(sentAtFailure < 20, `${sentAtFailure} requests were sent`);
});

test('does not start reading checks when the allowance cannot cover them', async () => {
  const replies = Array.from({ length: 30 }, (_, index) => pullRequestReply(index + 1));
  const lastPage = { '/pulls?state=all&sort=updated&direction=desc&per_page=100&page=1': { json: replies, headers: { 'x-ratelimit-remaining': '58' } } };
  const run = collect(replies, {}, lastPage);
  await assert.rejects(run.evidence, { code: 'allowance_too_small', message: /up to 120 requests/ });
  assert.equal(run.paths().length, 3);
});

test('reads a page of the list whose descriptions are very long', async () => {
  // GitHub allows 65,536 characters each; together these are over the 5 MB of other replies.
  const replies = Array.from({ length: 30 }, (_, index) => pullRequestReply(index + 1, { body: '\u{1F600}'.repeat(50_000) }));
  const evidence = await collect(replies).evidence;
  assert.equal(evidence.pull_requests.length, 30);
  assert.ok(!JSON.stringify(evidence).includes('\u{1F600}'));
});

test('checks the allowance for named pull requests before reading the first', async () => {
  const repository = { json: { full_name: 'example-org/example-repo', default_branch: 'main' }, headers: { 'x-ratelimit-remaining': '59' } };
  const numbers = Array.from({ length: 10 }, (_, index) => index + 1);
  const run = collect([], { selection: { kind: 'numbers', numbers } }, { '': repository });
  await assert.rejects(run.evidence, { code: 'allowance_too_small', message: /up to 60 requests, but GitHub allows only 59 more/ });
  assert.equal(run.paths().length, 1);
});
