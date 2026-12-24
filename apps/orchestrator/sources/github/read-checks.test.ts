import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGitHubClient } from './github-client.ts';
import { readChecks } from './read-checks.ts';
import { createFakeGitHub } from './testing/fake-github.ts';
import type { FakeReply } from './testing/fake-github.ts';
import { HEAD_COMMIT, MERGE_COMMIT } from './testing/sample-replies.ts';

const passedRun = { id: 1, name: 'test', status: 'completed', conclusion: 'success' };
const noRuns = { json: { total_count: 0, check_runs: [] } };
// GitHub's answer for a commit with no statuses at all: it still says 'pending'.
const noStatuses = { json: { state: 'pending', total_count: 0, statuses: [] } };

const runsPath = (commit: string) => `/commits/${commit}/check-runs?per_page=100`;
const statusPath = (commit: string) => `/commits/${commit}/status?per_page=100`;

async function read(replies: Record<string, FakeReply>, commits: { head_commit: string; merge_commit: string | null }) {
  const github = createFakeGitHub((path) => replies[path] ?? (path.includes('/status') ? noStatuses : noRuns));
  const client = createGitHubClient({ repository: { owner: 'example-org', name: 'example-repo' }, fetch: github.fetch, token: null });
  const checks = await readChecks(client, commits);
  return { checks, paths: github.requests.map((request) => request.path) };
}

const merged = { head_commit: HEAD_COMMIT, merge_commit: MERGE_COMMIT };
const notMerged = { head_commit: HEAD_COMMIT, merge_commit: null };

test('reads check runs and commit statuses at both commits of a merged pull request', async () => {
  const replies = {
    [runsPath(MERGE_COMMIT)]: { json: { total_count: 1, check_runs: [passedRun] } },
    [statusPath(MERGE_COMMIT)]: { json: { state: 'failure', total_count: 1, statuses: [{ context: 'deploy', state: 'failure' }] } },
  };
  const { checks, paths } = await read(replies, merged);
  const runs = [{ name: 'test', outcome: 'success' }, { name: 'deploy', outcome: 'failure' }];
  assert.deepEqual(checks, {
    merge_commit: { commit: MERGE_COMMIT, summary: 'failed', runs },
    head_commit: { commit: HEAD_COMMIT, summary: 'none', runs: [] },
  });
  assert.deepEqual(paths, [runsPath(MERGE_COMMIT), statusPath(MERGE_COMMIT), runsPath(HEAD_COMMIT), statusPath(HEAD_COMMIT)]);
});

test('a pass at the merge commit does not hide a failure at the head', async () => {
  const replies = {
    [runsPath(MERGE_COMMIT)]: { json: { total_count: 1, check_runs: [passedRun] } },
    [runsPath(HEAD_COMMIT)]: { json: { total_count: 1, check_runs: [{ ...passedRun, conclusion: 'failure' }] } },
  };
  const { checks } = await read(replies, merged);
  assert.deepEqual([checks.merge_commit?.summary, checks.head_commit.summary], ['passed', 'failed']);
});

test('a pull request that was not merged is read at its head commit', async () => {
  const { checks, paths } = await read({}, notMerged);
  assert.deepEqual(checks, { merge_commit: null, head_commit: { commit: HEAD_COMMIT, summary: 'none', runs: [] } });
  assert.deepEqual(paths, [runsPath(HEAD_COMMIT), statusPath(HEAD_COMMIT)]);
});

test('a merge that made no new commit is read once and recorded for both', async () => {
  const { checks, paths } = await read({}, { head_commit: MERGE_COMMIT, merge_commit: MERGE_COMMIT });
  assert.equal(checks.merge_commit?.commit, MERGE_COMMIT);
  assert.deepEqual(checks.head_commit, checks.merge_commit);
  assert.equal(paths.length, 2);
});

test('a failure on the second page of checks is not missed', async () => {
  const firstPage = Array.from({ length: 100 }, (_, index) => ({ ...passedRun, id: index + 1 }));
  const replies = {
    [runsPath(HEAD_COMMIT)]: { json: { total_count: 101, check_runs: firstPage } },
    [`${runsPath(HEAD_COMMIT)}&page=2`]: { json: { total_count: 101, check_runs: [{ ...passedRun, id: 101, conclusion: 'failure' }] } },
  };
  const { checks } = await read(replies, notMerged);
  assert.equal(checks.head_commit.runs.length, 101);
  assert.equal(checks.head_commit.summary, 'failed');
});

test('a check listed on two pages is counted once, and the ones it pushed out are missed aloud', async () => {
  const firstPage = Array.from({ length: 100 }, (_, index) => ({ ...passedRun, id: index + 1 }));
  const secondPath = `${runsPath(HEAD_COMMIT)}&page=2`;
  const withSecondPage = (check_runs: object[], total_count: number) => ({
    [runsPath(HEAD_COMMIT)]: { json: { total_count, check_runs: firstPage } },
    [secondPath]: { json: { total_count, check_runs } },
  });
  const overlapping = await read(withSecondPage([firstPage[99] ?? {}, { ...passedRun, id: 101 }], 101), notMerged);
  assert.equal(overlapping.checks.head_commit.runs.length, 101);
  await assert.rejects(read(withSecondPage(firstPage, 150), notMerged), { code: 'checks_incomplete' });

  const twice = { context: 'deploy', state: 'success' };
  await assert.rejects(read({ [statusPath(HEAD_COMMIT)]: { json: { total_count: 2, statuses: [twice, twice] } } }, notMerged), { code: 'checks_incomplete' });
});

test('refuses when GitHub lists fewer checks than it counts, or more than the limit', async () => {
  const short = { json: { total_count: 2, statuses: [] } };
  await assert.rejects(read({ [statusPath(HEAD_COMMIT)]: short }, notMerged), { code: 'checks_incomplete' });
  const many = { json: { total_count: 1_001, check_runs: [passedRun] } };
  await assert.rejects(read({ [runsPath(HEAD_COMMIT)]: many }, notMerged), { code: 'too_many_checks' });
});

test('refuses a commit GitHub does not have, and a check with no usable name', async () => {
  await assert.rejects(read({ [runsPath(HEAD_COMMIT)]: { status: 404 } }, notMerged), { code: 'commit_not_found' });
  const nameless = { json: { total_count: 1, check_runs: [{ ...passedRun, name: 7 }] } };
  await assert.rejects(read({ [runsPath(HEAD_COMMIT)]: nameless }, notMerged), { code: 'unexpected_reply', message: /check_runs\.0\.name/ });
});
