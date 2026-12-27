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
const commitReply = (sha: string, message: string) => ({ sha, commit: { message, committer: { date: DATE } } });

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

test('a change that was put back again is not reverted', async () => {
  const revert = commitReply(REVERT, `This reverts commit ${MERGE_COMMIT}.`);
  const reapply = commitReply(REAPPLY, `Reapply "Change 12"\n\nThis reverts commit ${REVERT}.`);
  assert.deepEqual(await revertIn(reapply, revert), { state: 'not_found' });
  const again = commitReply('e'.repeat(40), `This reverts commit ${REAPPLY}.`);
  assert.deepEqual(await revertIn(again, reapply, revert), REVERTED);
});

test('two messages that name each other do not loop', async () => {
  const first = commitReply(REVERT, `This reverts commit ${REAPPLY}.\n\nThis reverts commit ${MERGE_COMMIT}.`);
  const second = commitReply(REAPPLY, `This reverts commit ${REVERT}.`);
  assert.equal((await revertIn(first, second)).state, 'reverted');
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
