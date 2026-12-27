import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGitHubClient } from './github-client.ts';
import { findRevert, readHistory } from './read-reverts.ts';
import { createFakeGitHub } from './testing/fake-github.ts';
import { HEAD_COMMIT, MERGE_COMMIT } from './testing/sample-replies.ts';

const REVERT = 'c'.repeat(40);
const REAPPLY = 'd'.repeat(40);
const DATE = '2026-03-14T10:00:00Z';
const change = { number: 12, title: 'Change 12', head_commit: HEAD_COMMIT, merge_commit: MERGE_COMMIT, reached_default_branch: true };
const UNKNOWN = { state: 'unknown' };
const commitReply = (sha: string, message: string) => ({ sha, commit: { message, committer: { date: DATE } }, parents: [] });

async function history(pages: Record<string, unknown>[][]) {
  const github = createFakeGitHub((path) => ({ json: pages[Number(path.split('&page=')[1]) - 1] ?? [] }));
  const client = createGitHubClient({ repository: { owner: 'example-org', name: 'example-repo' }, fetch: github.fetch, token: null });
  return { read: await readHistory(client, 'main', '2026-03-12T10:00:00Z'), paths: github.requests.map((request) => request.path) };
}

// The change itself, squashed into one commit, and what came after it, newest first.
const CHANGE_REPLY = commitReply(MERGE_COMMIT, 'Change 12 (#12)');
const revertIn = async (...later: Record<string, unknown>[]) => findRevert(change, (await history([[...later, CHANGE_REPLY]])).read);
const REVERTED = { state: 'reverted', commit: REVERT, committed_at: DATE };

test('finds a commit whose message says that it reverts the merge commit', async () => {
  assert.deepEqual(await revertIn(commitReply(REVERT, `Revert "Change 12"\n\nThis reverts commit ${MERGE_COMMIT}.`)), REVERTED);
  const reversing = `Revert "Merge"\n\nThis reverts commit ${MERGE_COMMIT}, reversing\nchanges made to ${REAPPLY}.`;
  assert.deepEqual(await revertIn(commitReply(REVERT, reversing)), REVERTED);
});

test('finds a commit whose message names the pull request, in this repository only', async () => {
  assert.deepEqual(await revertIn(commitReply(REVERT, 'Revert "Change 12" (#13)\n\nReverts Example-Org/example-repo#12')), REVERTED);
  assert.deepEqual(await revertIn(commitReply(REVERT, 'Undo\r\n\r\nReverts #12\r\n')), REVERTED);
  for (const message of ['Reverts other-org/example-repo#12', 'Reverts #123', 'Revert "Change 13"', 'Change 12 again', 'Follow up on #12']) {
    assert.deepEqual(await revertIn(commitReply(REVERT, message)), { state: 'not_found' }, message);
  }
});

// A merge into the default branch: its first parent is where the branch was, the second what came in.
const mergeReply = (sha: string, message: string, before: string, broughtIn: string) => ({ ...commitReply(sha, message), parents: [{ sha: before }, { sha: broughtIn }] });
const REVERT_MERGE = 'e'.repeat(40);

test('finds the short commit id of git revert --reference, and one in capitals', async () => {
  assert.deepEqual(await revertIn(commitReply(REVERT, `This reverts commit ${MERGE_COMMIT.slice(0, 7)} (Change 12, 2026-03-12).`)), REVERTED);
  assert.deepEqual(await revertIn(commitReply(REVERT, `This reverts commit ${MERGE_COMMIT.toUpperCase()}.`)), REVERTED);
});

test('a message that says something else about reverting the change is not known', async () => {
  const messages = [
    'Reverts #12 only for the login page',
    'We may later say: Reverts #12',
    `This reverts commit ${MERGE_COMMIT} only for the login page.`,
    `This reverts commit ${MERGE_COMMIT}, except the migration.`,
    `This reverts commit ${MERGE_COMMIT}\nexcept for the migration.`,
    `This reverts commit ${MERGE_COMMIT}, reversing only the login page.`,
    'Reverts #12\r\nexcept for the migration.',
    `Try again (#13)\n\nThis reverts commit ${MERGE_COMMIT}.\n\n* Change 12\n\n(cherry picked from commit ${MERGE_COMMIT})`,
    `Try again (#13)\n\nThis reverts commit ${MERGE_COMMIT}.\n\n* Reapply "Change 12 (#12)"`,
    'Revert "Change 12" (#13)',
    'Revert "Revert "Change 12""',
  ];
  for (const message of messages) {
    assert.deepEqual(await revertIn(commitReply(REVERT, message)), UNKNOWN, message);
  }
});

test('a revert of one commit is not a revert of a pull request that may have had more', async () => {
  const revert = commitReply(REVERT, `This reverts commit ${MERGE_COMMIT}.`);
  const reply = async (...commits: Record<string, unknown>[]) => findRevert(change, (await history([commits])).read);
  // Merged by rebasing: the last of its commits does not name the pull request.
  assert.deepEqual(await reply(revert, commitReply(MERGE_COMMIT, 'Second step')), UNKNOWN);
  assert.deepEqual(await reply(revert), UNKNOWN);
  assert.deepEqual(await reply(revert, mergeReply(MERGE_COMMIT, 'Our own words', 'a'.repeat(40), 'f'.repeat(40))), REVERTED);
  assert.deepEqual(await reply(commitReply(REVERT, 'Reverts #12'), commitReply(MERGE_COMMIT, 'Second step')), REVERTED);
});

test('a message from before the merge does not show a revert', async () => {
  const { read } = await history([[CHANGE_REPLY, commitReply(REVERT, 'Reverts #12')]]);
  assert.deepEqual(findRevert(change, read), UNKNOWN);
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

test('the merge of a revert may say the same as the revert', async () => {
  const revert = commitReply(REVERT, `Revert "Change 12"\n\nThis reverts commit ${MERGE_COMMIT}, reversing\nchanges made to ${REAPPLY}.`);
  for (const title of ['Revert "Change 12" (#13)', 'Merge pull request #13 from example-org/undo\n\nRevert "Change 12"']) {
    const merge = mergeReply(REVERT_MERGE, `${title}\n\nReverts example-org/example-repo#12`, MERGE_COMMIT, REVERT);
    assert.deepEqual(await revertIn(merge, revert), { ...REVERTED, commit: REVERT_MERGE }, title);
  }
});

test('undoing a commit of the pull request is not known to undo all of it', async () => {
  const [before, first] = ['8'.repeat(40), '9'.repeat(40)];
  const merge = mergeReply(MERGE_COMMIT, 'Merge pull request #12 from example-org/work', before, HEAD_COMMIT);
  const last = { ...commitReply(HEAD_COMMIT, `Second step\n\nThis reverts commit ${first}.`), parents: [{ sha: first }] };
  const inHistory = [merge, last, { ...commitReply(first, 'First step'), parents: [{ sha: before }] }];
  const reply = async (...later: Record<string, unknown>[]) => findRevert(change, (await history([[...later, ...inHistory]])).read);
  // What its own commits undid is not a revert of the change.
  assert.deepEqual(await reply(), { state: 'not_found' });
  assert.deepEqual(await reply(commitReply(REVERT, `This reverts commit ${HEAD_COMMIT}.`)), UNKNOWN);
  assert.deepEqual(await reply(commitReply(REVERT, `This reverts commit ${first}.`)), UNKNOWN);
  assert.deepEqual(await reply(commitReply(REVERT, `This reverts commit ${MERGE_COMMIT}.`)), REVERTED);
});

test('a later title about putting the change back leaves the answer open', async () => {
  const revert = commitReply(REVERT, `This reverts commit ${MERGE_COMMIT}.`);
  for (const title of ['Reapply "Change 12" (#14)', 'Revert "Revert "Change 12"" (#14)']) {
    assert.deepEqual(await revertIn(commitReply(REAPPLY, title), revert), UNKNOWN, title);
  }
  // Another change can have the same title; this message says which one it means.
  assert.deepEqual(await revertIn(commitReply(REAPPLY, `Revert "Change 12"\n\nThis reverts commit ${'f'.repeat(40)}.`)), { state: 'not_found' });
});

test('any later mention of the change or its revert leaves the answer open', async () => {
  const revert = commitReply(REVERT, `Revert "Change 12" (#13)\n\nThis reverts commit ${MERGE_COMMIT}.`);
  const messages = [
    'Reverts #13 now that the outage is over',
    'Bring back #12',
    'See https://github.com/example-org/example-repo/pull/13',
    `Change 12\n\n(cherry picked from commit ${MERGE_COMMIT})`,
    `Reland ${REVERT.slice(0, 7)}`,
  ];
  for (const message of messages) {
    assert.deepEqual(await revertIn(commitReply(REAPPLY, message), revert), UNKNOWN, message);
  }
  assert.deepEqual(await revertIn(commitReply(REAPPLY, 'Like other-org/example-repo#13'), revert), REVERTED);
  // Said before the revert, it says nothing about what came after.
  assert.deepEqual(await revertIn(revert, commitReply(REAPPLY, 'Follow up on #12')), REVERTED);
});

test('a later revert of a pull request that no commit names may be the one that undid the change', async () => {
  const rebased = commitReply(REVERT, 'Reverts #12');
  assert.deepEqual(await revertIn(commitReply(REAPPLY, 'Reverts #13'), rebased), UNKNOWN);
  // An older pull request cannot be it, and neither can one with a commit of its own.
  assert.deepEqual(await revertIn(commitReply(REAPPLY, 'Reverts #11'), rebased), REVERTED);
  assert.deepEqual(await revertIn(commitReply(REAPPLY, 'Reverts #13'), commitReply('f'.repeat(40), 'Other (#13)'), rebased), REVERTED);
});

test('the merge that brings the revert in may name the change', async () => {
  const revert = commitReply(REVERT, `Revert "Change 12 (#12)"\n\nThis reverts commit ${MERGE_COMMIT}.`);
  const merge = mergeReply(REVERT_MERGE, 'Merge pull request #14 from example-org/undo\n\nRevert "Change 12 (#12)"', MERGE_COMMIT, REVERT);
  // The day it came into the branch is the day it was undone there.
  assert.deepEqual(await revertIn(merge, revert), { ...REVERTED, commit: REVERT_MERGE });
});

test('a long message that never ends its sentences is read quickly', async () => {
  for (const lineEnd of ['\r', '\n', '\u2028', ' ']) {
    const message = `This reverts commit aaaaaaa (${lineEnd}`.repeat(30_000) + lineEnd.repeat(500_000);
    const start = performance.now();
    await revertIn(commitReply(REVERT, message));
    assert.ok(performance.now() - start < 2000, JSON.stringify(lineEnd));
  }
});

test('messages with very many ids are read quickly', async () => {
  const lines = Array.from({ length: 500 }, (_, index) => `This reverts commit ${index.toString(16).padStart(40, '9')}.`).join('\n');
  const page = Array.from({ length: 100 }, (_, index) => commitReply(index.toString(16).padStart(40, '8'), `This reverts commit ${MERGE_COMMIT}.\n${lines}`));
  const { read } = await history([page, page, page, page, [CHANGE_REPLY]]);
  const start = performance.now();
  for (let count = 0; count < 100; count += 1) {
    assert.deepEqual(findRevert(change, read), UNKNOWN);
  }
  assert.ok(performance.now() - start < 5000);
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
  const commits = Array.from({ length: 98 }, (_, index) => commitReply(id(index), [index + 1, index + 2, index - 1].map((other) => `This reverts commit ${id(Math.max(other, 0))}.`).join('\n')));
  assert.equal((await revertIn(...commits, commitReply(REVERT, `This reverts commit ${MERGE_COMMIT}.`))).state, 'reverted');
});

test('reads the default branch since the first merge, page by page', async () => {
  const page = Array.from({ length: 100 }, () => commitReply(REAPPLY, 'Other work'));
  const { read, paths } = await history([page, [commitReply(REVERT, `This reverts commit ${MERGE_COMMIT}.`), CHANGE_REPLY]]);
  assert.deepEqual(findRevert(change, read), REVERTED);
  assert.deepEqual(paths, [1, 2].map((number) => `/commits?sha=main&since=2026-03-12T10%3A00%3A00Z&per_page=100&page=${number}`));
});

test('finding nothing in a history that is too long, or elsewhere, is not an answer', async () => {
  const page = Array.from({ length: 100 }, () => commitReply(REAPPLY, 'Other work'));
  const long = await history([page, page, page, page, page, page]);
  assert.equal(long.paths.length, 5);
  assert.deepEqual(findRevert(change, long.read), { state: 'unknown' });
  // A long history that reaches back to the change is enough for this change.
  const reaching = await history([[...page.slice(1), CHANGE_REPLY], page, page, page, page]);
  assert.deepEqual(findRevert(change, reaching.read), { state: 'not_found' });
  assert.deepEqual(findRevert(change, null), { state: 'unknown' });
  const { read } = await history([[]]);
  assert.deepEqual(findRevert({ ...change, reached_default_branch: false }, read), { state: 'unknown' });
  assert.deepEqual(findRevert({ ...change, merge_commit: null }, read), { state: 'unknown' });
});
