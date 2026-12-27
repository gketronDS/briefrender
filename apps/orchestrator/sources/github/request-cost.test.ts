import assert from 'node:assert/strict';
import { test } from 'node:test';
import { leastRequestsForNumbers, leastRequestsForPullRequest, newestCountWithoutToken } from './request-cost.ts';

const merged = { state: 'merged', base_branch: 'main', head_commit: 'a', merge_commit: 'b' } as const;

test('counts the requests a pull request certainly needs from what the list says about it', () => {
  const cost = (changes: object, withSizes = false) => leastRequestsForPullRequest({ ...merged, ...changes }, 'main', withSizes);
  assert.equal(cost({}), 2);
  assert.equal(cost({ base_branch: 'feature/part-1' }), 3);
  assert.equal(cost({ base_branch: 'feature/part-1' }, true), 4);
  assert.equal(cost({ merge_commit: 'a' }), 1);
  assert.equal(cost({ base_branch: 'feature/part-1', merge_commit: null }), 1);
  assert.equal(cost({ state: 'open', merge_commit: null }), 1);
});

test('for named pull requests nothing is known yet, so each counts as the cheapest', () => {
  assert.equal(leastRequestsForNumbers(9), 18);
});

test('without a token, the newest that fit in 60 requests an hour even when checks ran more than once', () => {
  // 1 for the repository, 2 pages of the list, and 7 or 8 for each pull request.
  assert.equal(newestCountWithoutToken(false), 8);
  assert.equal(newestCountWithoutToken(true), 7);
});
