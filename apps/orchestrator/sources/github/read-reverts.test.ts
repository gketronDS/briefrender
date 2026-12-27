import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGitHubClient } from './github-client.ts';
import { findRevert, readHistory } from './read-reverts.ts';
import { createFakeGitHub } from './testing/fake-github.ts';
import { MERGE_COMMIT } from './testing/sample-replies.ts';

const REVERT = 'c'.repeat(40);
const REAPPLY = 'd'.repeat(40);
const DATE = '2026-03-14T10:00:00Z';
const change = { number: 12, merge_commit: MERGE_COMMIT, reached_default_branch: true };
const commitReply = (sha: string, message: string) => ({ sha, commit: { message, committer: { date: DATE } }, parents: [] });

async function history(pages: Record<string, unknown>[][]) {
  const github = createFakeGitHub((path) => ({ json: pages[Number(path.split('&page=')[1]) - 1] ?? [] }));
  const client = createGitHubClient({ repository: { owner: 'example-org', name: 'example-repo' }, fetch: github.fetch, token: null });
  return { read: await readHistory(client, 'main', '2026-03-12T10:00:00Z'), paths: github.requests.map((request) => request.path) };
}

const revertIn = async (...commits: Record<string, unknown>[]) => findRevert(change, (await history([commits])).read);
const REVERTED = { state: 'reverted', commit: REVERT, committed_at: DATE };

test('finds a commit whose message says that it reverts the merge commit', async () => {
  assert.deepEqual(await revertIn(commitReply(REVERT, `Revert "Change 12"\n\nThis reverts commit ${MERGE_COMMIT}.`)), REVERTED);
  const reversing = `Revert "Merge"\n\nThis reverts commit ${MERGE_COMMIT}, reversing\nchanges made to ${REAPPLY}.`;
  assert.deepEqual(await revertIn(commitReply(REVERT, reversing)), REVERTED);
});

test('finds a commit whose message names the pull request, in this repository only', async () => {
  assert.deepEqual(await revertIn(commitReply(REVERT, 'Revert "Change 12" (#13)\n\nReverts Example-Org/example-repo#12')), REVERTED);
  assert.deepEqual(await revertIn(commitReply(REVERT, 'Undo\r\n\r\nReverts #12\r\n')), REVERTED);
  for (const message of ['Reverts other-org/example-repo#12', 'Reverts #123', 'We may later say: Reverts #12', 'Revert "Change 12"']) {
    assert.deepEqual(await revertIn(commitReply(REVERT, message)), { state: 'not_found' }, message);
  }
});

// A merge into the default branch: its first parent is where the branch was, the second what came in.
const mergeReply = (sha: string, message: string, before: string, broughtIn: string) => ({ ...commitReply(sha, message), parents: [{ sha: before }, { sha: broughtIn }] });
const REVERT_MERGE = 'e'.repeat(40);
const UNKNOWN = { state: 'unknown' };

test('finds the short commit id of git revert --reference, and one in capitals', async () => {
  assert.deepEqual(await revertIn(commitReply(REVERT, `This reverts commit ${MERGE_COMMIT.slice(0, 7)} (Change 12, 2026-03-12).`)), REVERTED);
  assert.deepEqual(await revertIn(commitReply(REVERT, `This reverts commit ${MERGE_COMMIT.toUpperCase()}.`)), REVERTED);
});

test('a revert of only a part, in words, is not a revert of the change', async () => {
  assert.deepEqual(await revertIn(commitReply(REVERT, 'Reverts #12 only for the login page')), { state: 'not_found' });
});

test('a change that may have been put back again is not known', async () => {
  const revert = commitReply(REVERT, `Revert "Change 12" (#13)\n\nThis reverts commit ${MERGE_COMMIT}.`);
  // The revert's own commit is named, or its pull request.
  assert.deepEqual(await revertIn(commitReply(REAPPLY, `This reverts commit ${REVERT}.`), revert), UNKNOWN);
  assert.deepEqual(await revertIn(commitReply(REAPPLY, 'Reverts #13'), revert), UNKNOWN);
  // The merge that brought the revert in is named, or the pull request in that merge's message.
  const merge = mergeReply(REVERT_MERGE, 'Merge pull request #14 from example-org/undo', MERGE_COMMIT, REVERT);
  assert.deepEqual(await revertIn(commitReply(REAPPLY, `This reverts commit ${REVERT_MERGE}, reversing`), merge, revert), UNKNOWN);
  assert.deepEqual(await revertIn(commitReply(REAPPLY, 'Reverts #14'), merge, revert), UNKNOWN);
});

test('one message that also reverts a commit that is not in the history is not known', async () => {
  // A pull request that undid the change and put it back, squashed into one commit.
  const message = `Try again\n\nThis reverts commit ${MERGE_COMMIT}.\n\nThis reverts commit ${'f'.repeat(40)}.`;
  assert.deepEqual(await revertIn(commitReply(REVERT, message)), UNKNOWN);
});

test('the revert of a later, unrelated merge does not matter', async () => {
  const revert = commitReply(REVERT, `This reverts commit ${MERGE_COMMIT}.`);
  const laterMerge = mergeReply(REVERT_MERGE, 'Merge pull request #20 from example-org/other', REVERT, 'f'.repeat(40));
  assert.deepEqual(await revertIn(commitReply(REAPPLY, `This reverts commit ${REVERT_MERGE}.`), laterMerge, revert), REVERTED);
});

test('messages that name each other end quickly', async () => {
  const id = (index: number) => index.toString(16).padStart(40, '0');
  const commits = Array.from({ length: 99 }, (_, index) => commitReply(id(index), [index + 1, index + 2, index - 1].map((other) => `This reverts commit ${id(Math.max(other, 0))}.`).join('\n')));
  assert.equal((await revertIn(...commits, commitReply(REVERT, `This reverts commit ${MERGE_COMMIT}.`))).state, 'reverted');
});

test('reads the default branch since the first merge, page by page', async () => {
  const page = Array.from({ length: 100 }, () => commitReply(REAPPLY, 'Other work'));
  const { read, paths } = await history([page, [commitReply(REVERT, `This reverts commit ${MERGE_COMMIT}.`)]]);
  assert.deepEqual(findRevert(change, read), REVERTED);
  assert.deepEqual(paths, [1, 2].map((number) => `/commits?sha=main&since=2026-03-12T10%3A00%3A00Z&per_page=100&page=${number}`));
});

test('finding nothing in a history that is too long, or elsewhere, is not an answer', async () => {
  const page = Array.from({ length: 100 }, () => commitReply(REAPPLY, 'Other work'));
  const long = await history([page, page, page, page, page, page]);
  assert.equal(long.paths.length, 5);
  assert.deepEqual(findRevert(change, long.read), { state: 'unknown' });
  assert.deepEqual(findRevert(change, null), { state: 'unknown' });
  const { read } = await history([[]]);
  assert.deepEqual(findRevert({ ...change, reached_default_branch: false }, read), { state: 'unknown' });
  assert.deepEqual(findRevert({ ...change, merge_commit: null }, read), { state: 'unknown' });
});
