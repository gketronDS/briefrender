import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findCommit, listKnownCommits } from './known-commits.ts';
import { sampleEvidence, samplePullRequest } from './testing/sample-evidence.ts';

const HEAD = 'abcdef1'.padEnd(40, '0');
const MERGE = 'abcdef2'.padEnd(40, '0');
const TWIN = 'abcdef1'.padEnd(40, '9');

const evidence = sampleEvidence([samplePullRequest(3, { head: HEAD, merge: MERGE }), samplePullRequest(5, { head: TWIN })]);
const known = listKnownCommits(evidence);

function found(commitId: string): string {
  const result = findCommit(known, commitId);
  return typeof result === 'string' ? result : result.commit;
}

const cases: [name: string, commitId: string, expected: string][] = [
  ['a whole id', HEAD, HEAD],
  ['the beginning of one commit', MERGE.slice(0, 7), MERGE],
  ['any letter case', MERGE.slice(0, 7).toUpperCase(), MERGE],
  ['the beginning of two commits', 'abcdef1', 'too_short'],
  ['one more digit that tells them apart', 'abcdef19', TWIN],
  ['a commit the record does not have', '1234567', 'unknown'],
  // Only the beginning counts: these digits stand in the middle of every id.
  ['the middle of a commit', '0000000', 'unknown'],
];

for (const [name, commitId, expected] of cases) {
  test(`finds a commit by ${name}`, () => {
    assert.equal(found(commitId), expected);
  });
}

test('one commit in two places is one commit', () => {
  // Pull request 3 made no commit of its own when it merged, and 5 starts from the same one.
  const shared = listKnownCommits(sampleEvidence([samplePullRequest(3, { head: HEAD, merge: HEAD }), samplePullRequest(5, { head: HEAD.toUpperCase() })]));
  const result = findCommit(shared, 'abcdef1');
  assert.ok(typeof result !== 'string');
  assert.deepEqual(result.places.map(({ role, pullRequest }) => [role, pullRequest.number]), [['merge', 3], ['head', 3], ['head', 5]]);
});
