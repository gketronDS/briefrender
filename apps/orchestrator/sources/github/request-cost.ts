// How many requests a collection needs. Two different questions are answered here.
//
// The least it can need: when GitHub allows fewer than that, the collection certainly cannot
// finish, and it is refused before it uses the allowance up. It is not refused for requests it
// may turn out not to need.
//
// How many pull requests always fit without a token: that counts the most each can need. Only
// a commit with more than 100 checks of one kind can take more, a request for each 100.
import type { PullRequestFacts } from './read-pull-request.ts';

// A commit GitHub no longer has is found out by the first request about it.
const LEAST_FOR_ONE_COMMIT = 1;
// Check runs, commit statuses, and the workflows when a check ran more than once.
const MOST_FOR_ONE_COMMIT = 3;
// Asking whether a change merged into another branch has reached the default one.
const REQUESTS_FOR_REACH = 1;
// Reading a pull request by its number, when it is not taken from the list.
const REQUESTS_TO_READ_BY_NUMBER = 1;
// A merged pull request has two commits to look at.
const DEAREST_PULL_REQUEST = 2 * MOST_FOR_ONE_COMMIT + REQUESTS_FOR_REACH;

const HOURLY_ALLOWANCE_WITHOUT_TOKEN = 60;
// The repository, a page of the list, and the empty page that ends a short list.
const REQUESTS_BEFORE_THE_FIRST = 3;

type CostFacts = Pick<PullRequestFacts, 'state' | 'base_branch' | 'head_commit' | 'merge_commit'>;

export function leastRequestsForPullRequest(facts: CostFacts, defaultBranch: string): number {
  const isMergedWithCommit = facts.state === 'merged' && facts.merge_commit !== null;
  const hasTwoCommits = isMergedWithCommit && facts.merge_commit !== facts.head_commit;
  const asksForReach = isMergedWithCommit && facts.base_branch !== defaultBranch;

  const forChecks = hasTwoCommits ? 2 * LEAST_FOR_ONE_COMMIT : LEAST_FOR_ONE_COMMIT;
  const forReach = asksForReach ? REQUESTS_FOR_REACH : 0;
  return forChecks + forReach;
}

// A named pull request is first read by its number. Until then only its head commit is certain.
export function leastRequestsForNumbers(count: number): number {
  return count * (LEAST_FOR_ONE_COMMIT + REQUESTS_TO_READ_BY_NUMBER);
}

export function newestCountWithoutToken(): number {
  return Math.floor((HOURLY_ALLOWANCE_WITHOUT_TOKEN - REQUESTS_BEFORE_THE_FIRST) / DEAREST_PULL_REQUEST);
}
