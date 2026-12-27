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

test('stops at the first page when the allowance cannot cover the further pages', async () => {
  const check_runs = Array.from({ length: 100 }, (_, index) => ({ ...passedRun, id: index + 1 }));
  const firstPage = { json: { total_count: 950, check_runs }, headers: { 'x-ratelimit-remaining': '8' } };
  await assert.rejects(read({ [runsPath(HEAD_COMMIT)]: firstPage }, notMerged), { code: 'allowance_too_small', message: /up to 9 requests/ });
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

test('a commit GitHub no longer has is marked, and the other commit is still read', async () => {
  // 422 is what GitHub really answers here for a commit it does not have.
  const { checks } = await read({ [runsPath(MERGE_COMMIT)]: { status: 422 }, [runsPath(HEAD_COMMIT)]: { json: { total_count: 1, check_runs: [passedRun] } } }, merged);
  assert.deepEqual(checks.merge_commit, { commit: MERGE_COMMIT, summary: 'unavailable', unavailable_reason: 'commit_not_found', runs: [] });
  assert.equal(checks.head_commit.summary, 'passed');
});

test('checks that GitHub does not show are not taken for a missing commit', async () => {
  for (const path of [runsPath(MERGE_COMMIT), statusPath(MERGE_COMMIT)]) {
    await assert.rejects(read({ [path]: { status: 404 } }, merged), { code: 'checks_not_visible', message: /does not show the checks of commit b{40} .*\(HTTP 404\)/ });
  }
});

test('a missing permission or a used-up allowance is not taken for a missing commit', async () => {
  await assert.rejects(read({ [runsPath(MERGE_COMMIT)]: { status: 403 } }, merged), { code: 'access_refused' });
  const usedUp = { status: 403, headers: { 'x-ratelimit-remaining': '0' } };
  await assert.rejects(read({ [runsPath(MERGE_COMMIT)]: usedUp }, merged), { code: 'allowance_used_up' });
});

test('refuses a check with no usable name', async () => {
  const nameless = { json: { total_count: 1, check_runs: [{ ...passedRun, name: 7 }] } };
  await assert.rejects(read({ [runsPath(HEAD_COMMIT)]: nameless }, notMerged), { code: 'unexpected_reply', message: /check_runs\.0\.name/ });
});

// The next tests use the shape of real replies: GitHub's filter=latest drops an earlier
// attempt inside one check suite, but lists the runs of every other suite of the commit.
const ACTIONS = { id: 15_368, slug: 'github-actions' };
const OTHER_APP = { id: 77, slug: 'example-ci' };
const runOf = (id: number, conclusion: string | null, suite: number, app: object | null = ACTIONS, name = 'test') => ({
  id, name, status: conclusion === null ? 'in_progress' : 'completed', conclusion, app, check_suite: { id: suite },
});
const workflowsPath = `/actions/runs?head_sha=${HEAD_COMMIT}&per_page=100`;
const workflowRun = (suite: number, workflow_id = 5, event = 'pull_request', head_branch: string | null = 'feature') => ({ check_suite_id: suite, workflow_id, event, head_branch });

async function outcomesAtHead(check_runs: object[], workflows: FakeReply = { json: { workflow_runs: [] } }) {
  const listed = { json: { total_count: check_runs.length, check_runs } };
  const { checks, paths } = await read({ [runsPath(HEAD_COMMIT)]: listed, [workflowsPath]: workflows }, notMerged);
  return { outcomes: checks.head_commit.runs.map((run) => run.outcome), summary: checks.head_commit.summary, paths };
}

test('only the latest run of the same workflow counts, in whatever order they are listed', async () => {
  const workflows = { json: { workflow_runs: [workflowRun(20), workflowRun(10)] } };
  const failedThenPassed = [runOf(2, 'success', 20), runOf(1, 'failure', 10)];
  for (const listed of [failedThenPassed, failedThenPassed.toReversed()]) {
    const { outcomes, summary } = await outcomesAtHead(listed, workflows);
    assert.deepEqual([outcomes, summary], [['success'], 'passed']);
  }
  assert.deepEqual((await outcomesAtHead([runOf(2, 'failure', 20), runOf(1, 'success', 10)], workflows)).summary, 'failed');
  assert.deepEqual((await outcomesAtHead([runOf(2, null, 20), runOf(1, 'success', 10)], workflows)).summary, 'pending');
});

test('a later run that was skipped does not hide the result of an earlier one', async () => {
  const workflows = { json: { workflow_runs: [workflowRun(20), workflowRun(10)] } };
  assert.deepEqual((await outcomesAtHead([runOf(2, 'skipped', 20), runOf(1, 'failure', 10)], workflows)).outcomes, ['failure']);
  assert.deepEqual((await outcomesAtHead([runOf(2, 'skipped', 20), runOf(1, 'skipped', 10)], workflows)).outcomes, ['skipped']);
});

test('a later run without a clear result, or with fewer jobs of the name, does not hide a failure', async () => {
  const workflows = { json: { workflow_runs: [workflowRun(20), workflowRun(10)] } };
  const failed = runOf(1, 'failure', 10);
  const twoJobs = [failed, runOf(2, 'success', 10)];
  const cases: [string, object[]][] = [
    ['one of two jobs was skipped', [...twoJobs, runOf(3, 'skipped', 20), runOf(4, 'success', 20)]],
    ['only one of two jobs ran', [...twoJobs, runOf(3, 'success', 20)]],
    ...['skipped', 'neutral', 'stale', 'cancelled'].map((conclusion): [string, object[]] => [conclusion, [failed, runOf(3, conclusion, 20), runOf(4, 'success', 20, ACTIONS, 'lint')]]),
  ];
  for (const [what, listed] of cases) {
    const { outcomes, summary } = await outcomesAtHead(listed, workflows);
    assert.deepEqual([outcomes.includes('failure'), summary], [true, 'failed'], what);
  }
  const bothPassedLater = [...twoJobs, runOf(3, 'success', 20), runOf(4, 'success', 20)];
  assert.equal((await outcomesAtHead(bothPassedLater, workflows)).summary, 'passed');
  assert.equal((await outcomesAtHead([runOf(1, 'cancelled', 10), runOf(2, 'success', 20)], workflows)).summary, 'passed');
});

test('checks with the same name from another workflow, event, branch, app or job stay separate', async () => {
  const listed = [runOf(2, 'success', 20), runOf(1, 'failure', 10)];
  // The last one is a run whose branch GitHub does not name.
  for (const other of [workflowRun(10, 6), workflowRun(10, 5, 'push'), workflowRun(10, 5, 'pull_request', 'v1.0'), workflowRun(10, 5, 'pull_request', null)]) {
    assert.deepEqual((await outcomesAtHead(listed, { json: { workflow_runs: [workflowRun(20), other] } })).summary, 'failed');
  }
  const otherApp = await outcomesAtHead([runOf(2, 'success', 20), runOf(1, 'failure', 10, OTHER_APP)]);
  assert.deepEqual([otherApp.summary, otherApp.paths.includes(workflowsPath)], ['failed', false]);
  // Inside one suite GitHub has already dropped the earlier attempts, so these are two jobs.
  assert.equal((await outcomesAtHead([runOf(2, 'success', 10), runOf(1, 'failure', 10)])).summary, 'failed');
  assert.equal((await outcomesAtHead([runOf(2, 'success', 20, null), runOf(1, 'failure', 10, null)])).summary, 'failed');
});

test('another app has no workflows, so its latest suite counts without a further request', async () => {
  const { summary, paths } = await outcomesAtHead([runOf(2, 'success', 20, OTHER_APP), runOf(1, 'failure', 10, OTHER_APP)]);
  assert.deepEqual([summary, paths.includes(workflowsPath)], ['passed', false]);
});

test('when the workflows cannot be read every run counts, but a used-up allowance still stops', async () => {
  const listed = [runOf(2, 'success', 20), runOf(1, 'failure', 10)];
  assert.equal((await outcomesAtHead(listed, { status: 403 })).summary, 'failed');
  await assert.rejects(outcomesAtHead(listed, { status: 403, headers: { 'x-ratelimit-remaining': '0' } }), { code: 'allowance_used_up' });
});
