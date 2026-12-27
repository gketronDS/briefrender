// How many requests a collection can need, so that one that cannot finish inside GitHub's
// hourly allowance is refused before it uses the allowance up. Two things show only later and
// are not counted: a commit with more than 100 checks of one kind takes a request for each
// 100, and one where a check ran more than once can take a request for its workflows. Those are
// added to the plan when they show.
import type { PullRequestFacts } from './read-pull-request.ts';

// Check runs and commit statuses.
const REQUESTS_FOR_ONE_COMMIT = 2;
// Asking whether a change merged into another branch has reached the default one.
const REQUESTS_FOR_REACH = 1;
const REQUESTS_FOR_SIZES = 1;
// A merged pull request has two commits to look at.
const DEAREST_PULL_REQUEST = 2 * REQUESTS_FOR_ONE_COMMIT + REQUESTS_FOR_REACH;

const HOURLY_ALLOWANCE_WITHOUT_TOKEN = 60;
// The repository, a page of the list, and the empty page that ends a short list.
const REQUESTS_BEFORE_THE_FIRST = 3;

type CostFacts = Pick<PullRequestFacts, 'state' | 'base_branch' | 'head_commit' | 'merge_commit'>;

export function mostRequestsForPullRequest(facts: CostFacts, defaultBranch: string, withSizes: boolean): number {
  const isMergedWithCommit = facts.state === 'merged' && facts.merge_commit !== null;
  const hasTwoCommits = isMergedWithCommit && facts.merge_commit !== facts.head_commit;
  const asksForReach = isMergedWithCommit && facts.base_branch !== defaultBranch;

  const forChecks = hasTwoCommits ? 2 * REQUESTS_FOR_ONE_COMMIT : REQUESTS_FOR_ONE_COMMIT;
  const forReach = asksForReach ? REQUESTS_FOR_REACH : 0;
  const forSizes = withSizes ? REQUESTS_FOR_SIZES : 0;
  return forChecks + forReach + forSizes;
}

// A named pull request is first read by its number, in the request that also gives its sizes.
export function mostRequestsForNumbers(count: number): number {
  return count * (DEAREST_PULL_REQUEST + REQUESTS_FOR_SIZES);
}

export function newestCountWithoutToken(withSizes: boolean): number {
  const forEach = DEAREST_PULL_REQUEST + (withSizes ? REQUESTS_FOR_SIZES : 0);
  return Math.floor((HOURLY_ALLOWANCE_WITHOUT_TOKEN - REQUESTS_BEFORE_THE_FIRST) / forEach);
}
