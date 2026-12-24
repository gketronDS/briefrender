import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mostRequestsForNumbers, mostRequestsForPullRequest, newestCountWithoutToken } from './request-cost.ts';

const merged = { state: 'merged', base_branch: 'main', head_commit: 'a', merge_commit: 'b' } as const;

test('counts the requests a pull request needs from what the list says about it', () => {
  const cost = (changes: object, withSizes = false) => mostRequestsForPullRequest({ ...merged, ...changes }, 'main', withSizes);
  assert.equal(cost({}), 4);
  assert.equal(cost({ base_branch: 'feature/part-1' }), 5);
  assert.equal(cost({ base_branch: 'feature/part-1' }, true), 6);
  assert.equal(cost({ merge_commit: 'a' }), 2);
  assert.equal(cost({ base_branch: 'feature/part-1', merge_commit: null }), 2);
  assert.equal(cost({ state: 'open', merge_commit: null }), 2);
});

test('for named pull requests nothing is known yet, so each counts as the dearest', () => {
  assert.equal(mostRequestsForNumbers(9), 54);
});

test('without a token, the newest that always fit in 60 requests an hour', () => {
  // 1 for the repository, 2 pages of the list, and 5 or 6 for each pull request.
  assert.equal(newestCountWithoutToken(false), 11);
  assert.equal(newestCountWithoutToken(true), 9);
});
