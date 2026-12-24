// Pages through a repository's pull requests, newest update first, and keeps those inside the
// time window. Page numbers are counted here; the Link header of a reply is ignored.
import { MAX_PULL_REQUESTS } from '../../../../packages/contracts/src/repository-evidence.ts';
import type { GitHubClient } from './github-client.ts';
import { tooManyPages, tooManyPullRequests } from './github-errors.ts';
import { PULL_REQUESTS_PER_PAGE, parsePullRequestPage } from './read-pull-request.ts';
import type { PullRequestFacts } from './read-pull-request.ts';

const MAX_PAGES = 10;
// How many are taken when no window is given.
export const NEWEST_COUNT = 30;

// ISO times; both ends are inside the window, and null leaves that end open.
export interface TimeWindow {
  since: string | null;
  until: string | null;
}

// The time that places a pull request in the window: when it was merged or dropped, or, while
// it is open, when it last changed.
function decidingTime(facts: PullRequestFacts): number {
  if (facts.state === 'merged') {
    return Date.parse(facts.merged_at ?? facts.updated_at);
  }
  if (facts.state === 'closed_unmerged') {
    return Date.parse(facts.closed_at ?? facts.updated_at);
  }
  return Date.parse(facts.updated_at);
}

// Times are compared as numbers: GitHub writes whole seconds and the window has milliseconds,
// so comparing them as text could go wrong at the edges.
function isInWindow(facts: PullRequestFacts, window: TimeWindow): boolean {
  const time = decidingTime(facts);
  const isAfterStart = window.since === null || time >= Date.parse(window.since);
  const isBeforeEnd = window.until === null || time <= Date.parse(window.until);
  return isAfterStart && isBeforeEnd;
}

// Merging and closing are updates too, so a pull request last updated before the window cannot
// have been merged or closed inside it, and neither can any on a later page.
function isWholePageOlder(page: PullRequestFacts[], window: TimeWindow): boolean {
  const since = window.since;
  return since !== null && page.every((facts) => Date.parse(facts.updated_at) < Date.parse(since));
}

export async function listPullRequests(client: GitHubClient, window: TimeWindow): Promise<PullRequestFacts[]> {
  const hasWindow = window.since !== null || window.until !== null;
  // By number: a pull request updated while the pages are read can appear on two of them.
  const kept = new Map<number, PullRequestFacts>();

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const raw = await client.get(`/pulls?state=all&sort=updated&direction=desc&per_page=${PULL_REQUESTS_PER_PAGE}&page=${page}`);
    const listed = parsePullRequestPage(raw, client.repository);
    if (listed.length === 0) {
      return [...kept.values()];
    }

    for (const facts of listed) {
      if (!kept.has(facts.number) && isInWindow(facts, window)) {
        kept.set(facts.number, facts);
      }
      if (!hasWindow && kept.size === NEWEST_COUNT) {
        return [...kept.values()];
      }
    }
    if (kept.size > MAX_PULL_REQUESTS) {
      throw tooManyPullRequests(MAX_PULL_REQUESTS);
    }
    if (isWholePageOlder(listed, window)) {
      return [...kept.values()];
    }
  }
  throw tooManyPages(MAX_PAGES);
}
