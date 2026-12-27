import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectRepositoryEvidence } from './collect-evidence.ts';
import type { EvidenceRequest } from './collect-evidence.ts';
import { createGitHubClient } from './github-client.ts';
import { newestCountWithoutToken } from './request-cost.ts';
import { createFakeGitHub } from './testing/fake-github.ts';
import type { FakeReply } from './testing/fake-github.ts';
import { HEAD_COMMIT, MERGE_COMMIT, OPEN, pullRequestReply } from './testing/sample-replies.ts';

const NEWEST: EvidenceRequest['selection'] = { kind: 'newest', count: 30 };
// GitHub reports these for a pull request read by its number. They are not kept.
const SIZES = { changed_files: 2, additions: 10, deletions: 1 };

// Answers for a repository with the given pull requests, each with one passed check run.
// `allowed` is how many requests GitHub answers before its allowance is used up.
function collect(pullRequests: Record<string, unknown>[], request: Partial<EvidenceRequest> = {}, overrides: Record<string, FakeReply> = {}, allowed = Infinity) {
  let remaining = allowed;
  const github = createFakeGitHub((path): FakeReply => {
    if (remaining === 0) return { status: 403, headers: { 'x-ratelimit-remaining': '0' } };
    remaining -= 1;
    const reply = answer(path);
    return allowed === Infinity ? reply : { ...reply, headers: { 'x-ratelimit-remaining': String(remaining) } };
  });
  const answer = (path: string): FakeReply => {
    const override = overrides[path];
    if (override !== undefined) return override;
    if (path === '') return { json: { full_name: 'example-org/example-repo', default_branch: 'main', private: false } };
    if (path.startsWith('/pulls?')) return { json: path.endsWith('&page=1') ? pullRequests : [] };
    const byNumber = pullRequests.find((reply) => path === `/pulls/${String(reply.number)}`);
    if (byNumber !== undefined) return { json: { ...byNumber, ...SIZES } };
    if (path.includes('/check-runs')) return { json: { total_count: 1, check_runs: [{ id: 1, name: 'test', status: 'completed', conclusion: 'success' }] } };
    if (path.startsWith('/compare/')) return { json: { status: 'diverged' } };
    if (path.startsWith('/releases?') || path.startsWith('/commits?')) return { json: [] };
    if (path.includes('/status')) return { json: { state: 'pending', total_count: 0, statuses: [] } };
    return { status: 404 };
  };
  const client = createGitHubClient({ repository: { owner: 'example-org', name: 'example-repo' }, fetch: github.fetch, token: null });
  const evidence = collectRepositoryEvidence(client, { selection: NEWEST, now: () => new Date('2026-04-01T08:00:00Z'), ...request });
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
  assert.ok(run.paths().every((path) => !/^\/pulls\/\d/.test(path)));
});

test('the file says when it holds only the newest pull requests', async () => {
  const selection = { kind: 'newest', count: 2 } as const;
  const evidence = await collect([1, 2, 3].map((number) => pullRequestReply(number)), { selection }).evidence;
  assert.deepEqual([evidence.selection, evidence.complete, evidence.incomplete_reason], [selection, false, 'newest_limit']);
});

test('named pull requests are read one by one, without the list', async () => {
  const run = collect([pullRequestReply(12), pullRequestReply(3)], { selection: { kind: 'numbers', numbers: [12, 3] } });
  const evidence = await run.evidence;
  assert.deepEqual(evidence.pull_requests.map((pullRequest) => pullRequest.number), [3, 12]);
  assert.ok(evidence.pull_requests.every((pullRequest) => !('additions' in pullRequest)));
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

test('does not start reading checks when the allowance certainly cannot cover them', async () => {
  const replies = Array.from({ length: 30 }, (_, index) => pullRequestReply(index + 1));
  const lastPage = { '/pulls?state=all&sort=updated&direction=desc&per_page=100&page=1': { json: replies, headers: { 'x-ratelimit-remaining': '58' } } };
  const run = collect(replies, {}, lastPage);
  await assert.rejects(run.evidence, { code: 'allowance_too_small', message: /at least 60 more requests/ });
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
  const numbers = Array.from({ length: 30 }, (_, index) => index + 1);
  const run = collect([], { selection: { kind: 'numbers', numbers } }, { '': repository });
  await assert.rejects(run.evidence, { code: 'allowance_too_small', message: /at least 60 more requests, but GitHub allows only 59/ });
  assert.equal(run.paths().length, 1);
});

// A repository without a token: every check ran twice, so each commit takes a further request.
function collectWithRepeats(pullRequests: Record<string, unknown>[], allowed: number, request: Partial<EvidenceRequest> = {}) {
  const run = (id: number) => ({ id, name: 'test', status: 'completed', conclusion: 'success', app: { id: 7, slug: 'github-actions' }, check_suite: { id } });
  const twice = { json: { total_count: 2, check_runs: [run(1), run(2)] } };
  const overrides: Record<string, FakeReply> = {};
  for (const commit of [HEAD_COMMIT, MERGE_COMMIT]) {
    overrides[`/commits/${commit}/check-runs?per_page=100`] = twice;
    overrides[`/actions/runs?head_sha=${commit}&per_page=100`] = { json: { workflow_runs: [] } };
  }
  return collect(pullRequests, request, overrides, allowed);
}

test('a run is not refused for requests it may turn out not to need', async () => {
  // At most 1 + 9 * 8 requests; really 1 + 9 * 4, because every pull request is open.
  const pullRequests = Array.from({ length: 9 }, (_, index) => pullRequestReply(index + 1, OPEN));
  const run = collectWithRepeats(pullRequests, 60, { selection: { kind: 'numbers', numbers: pullRequests.map((_, index) => index + 1) } });
  assert.equal((await run.evidence).pull_requests.length, 9);
  assert.equal(run.paths().length, 37);
});

test('the newest that are read without a token fit in its allowance', async () => {
  const pullRequests = Array.from({ length: 20 }, (_, index) => pullRequestReply(index + 1, { base: { ref: 'part-1' } }));
  const selection = { kind: 'newest', count: newestCountWithoutToken() } as const;
  const run = collectWithRepeats(pullRequests, 60, { selection });
  assert.equal((await run.evidence).pull_requests.length, 8);
  assert.ok(run.paths().length <= 60);
});

test('when the allowance runs out, what was read is kept and marked as a part', async () => {
  const pullRequests = Array.from({ length: 5 }, (_, index) => pullRequestReply(index + 1));
  const selection = { kind: 'numbers', numbers: [1, 2, 3, 4, 5] } as const;
  // 26 requests are needed for the pull requests, so the run gets into the last pull request and no further.
  const run = collect(pullRequests, { selection: { ...selection, numbers: [...selection.numbers] } }, {}, 23);
  const evidence = await run.evidence;
  assert.deepEqual([evidence.complete, evidence.incomplete_reason], [false, 'request_limit']);
  assert.deepEqual(evidence.pull_requests.map((pullRequest) => pullRequest.number), [1, 2, 3, 4]);
  assert.deepEqual([evidence.not_read, evidence.selection], [[5], selection]);
  assert.equal(run.paths().length, 24);
});

test('a short block also keeps what was read, and nothing is sent after it', async () => {
  const pullRequests = Array.from({ length: 30 }, (_, index) => pullRequestReply(index + 1));
  const blocked = { status: 403, headers: { 'retry-after': '60' } };
  const run = collect(pullRequests, { selection: { kind: 'numbers', numbers: pullRequests.map((_, index) => index + 1) } }, { '/pulls/6': blocked });
  const evidence = await run.evidence;
  assert.deepEqual([evidence.complete, evidence.incomplete_reason], [false, 'request_limit']);
  assert.equal(evidence.pull_requests.length + (evidence.not_read?.length ?? 0), 30);
  assert.ok(evidence.not_read?.includes(6));
  const paths = run.paths();
  // Only the requests of the three other pull requests in flight can come after it.
  assert.ok(paths.length - paths.indexOf('/pulls/6') <= 4, paths.join(' '));
});

test('when the limit comes before the first pull request is read, the collection is refused', async () => {
  const run = collect([pullRequestReply(1)], {}, {}, 5);
  await assert.rejects(run.evidence, { code: 'allowance_used_up' });
});

const HISTORY_PATH = '/commits?sha=main&since=2026-03-12T09%3A00%3A00.000Z&per_page=100&page=1';
const RELEASE = { tag_name: 'v2', name: 'Two', draft: false, prerelease: false, published_at: '2026-03-20T10:00:00Z' };
const REVERT_COMMIT = { sha: 'c'.repeat(40), commit: { message: 'Undo\n\nReverts #3', committer: { date: '2026-03-14T10:00:00Z' } }, parents: [] };
const NOT_KNOWN = { state: 'unknown' };

test('records the release and the revert of each merged change, and nothing for the others', async () => {
  const comparison = `/compare/${MERGE_COMMIT}...refs%2Ftags%2Fv2?per_page=1`;
  const overrides = { '/releases?per_page=100': { json: [RELEASE] }, [comparison]: { json: { status: 'ahead' } }, [HISTORY_PATH]: { json: [REVERT_COMMIT] } };
  const evidence = await collect([pullRequestReply(3), pullRequestReply(4), pullRequestReply(5, OPEN)], {}, overrides).evidence;
  const reverted = { state: 'reverted', commit: REVERT_COMMIT.sha, committed_at: '2026-03-14T10:00:00Z' };
  const released = { state: 'released', tag: 'v2' };
  assert.deepEqual(evidence.pull_requests.map(({ release, revert }) => [release, revert]), [[released, reverted], [released, { state: 'not_found' }], [undefined, undefined]]);
  assert.deepEqual(evidence.releases, [{ tag: 'v2', name: 'Two', published_at: '2026-03-20T10:00:00Z', prerelease: false }]);
});

test('without a merged change, asks for neither releases nor commits', async () => {
  const run = collect([pullRequestReply(5, OPEN)]);
  assert.equal((await run.evidence).releases, undefined);
  assert.ok(run.paths().every((path) => !path.startsWith('/releases') && !path.startsWith('/commits?')));
});

test('a failure to read releases or commits leaves them not known and keeps the rest', async () => {
  const failing = { '/releases?per_page=100': { status: 502 }, [HISTORY_PATH]: { status: 403 } };
  const evidence = await collect([pullRequestReply(3)], {}, failing).evidence;
  assert.deepEqual([evidence.complete, evidence.releases], [true, undefined]);
  assert.deepEqual([evidence.pull_requests[0]?.release, evidence.pull_requests[0]?.revert], [NOT_KNOWN, NOT_KNOWN]);
});

test('an allowance that runs out after the last pull request leaves the list complete', async () => {
  // 1 for the repository, 2 pages of the list and 4 for the pull request.
  const run = collect([pullRequestReply(3)], {}, {}, 7);
  const evidence = await run.evidence;
  assert.deepEqual([evidence.complete, evidence.incomplete_reason], [true, null]);
  assert.deepEqual([evidence.pull_requests[0]?.release, evidence.pull_requests[0]?.revert], [NOT_KNOWN, NOT_KNOWN]);
  assert.equal(run.paths().length, 8);
});

test('an allowance that runs out while looking for a release keeps the pull requests', async () => {
  const run = collect([pullRequestReply(3)], {}, { '/releases?per_page=100': { json: [RELEASE] } }, 9);
  const evidence = await run.evidence;
  assert.ok(run.paths().at(-1)?.startsWith('/compare/'));
  assert.deepEqual([evidence.complete, evidence.releases?.length, evidence.pull_requests.length], [true, 1, 1]);
  assert.deepEqual([evidence.pull_requests[0]?.release, evidence.pull_requests[0]?.revert], [NOT_KNOWN, { state: 'not_found' }]);
});

test('looks through the commits since the first of the merges', async () => {
  const later = pullRequestReply(4, { merged_at: '2026-03-15T10:00:00Z', updated_at: '2026-03-15T10:00:00Z', closed_at: '2026-03-15T10:00:00Z' });
  const run = collect([later, pullRequestReply(3)]);
  await run.evidence;
  assert.deepEqual(run.paths().filter((path) => path.startsWith('/commits?')), [HISTORY_PATH]);
});
