// Pages through a repository's pull requests, newest update first, and keeps the newest ones or
// those inside a time window. Page numbers are counted here; the Link header of a reply is ignored.
import { MAX_PULL_REQUESTS } from '../../../../packages/contracts/src/repository-evidence.ts';
import type { GitHubClient } from './github-client.ts';
import { tooManyPages, tooManyPullRequests } from './github-errors.ts';
import { PULL_REQUESTS_PER_PAGE, parsePullRequestPage } from './read-pull-request.ts';
import type { PullRequestFacts } from './read-pull-request.ts';

const MAX_PAGES = 10;
// ISO times; both ends are inside the window, and null leaves that end open.
export interface TimeWindow {
  since: string | null;
  until: string | null;
}

export type ListSelection = { kind: 'newest'; count: number } | ({ kind: 'window' } & TimeWindow);

export interface ListedPullRequests {
  pullRequests: PullRequestFacts[];
  // False when there are more than the newest that were asked for.
  complete: boolean;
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

export async function listPullRequests(client: GitHubClient, selection: ListSelection): Promise<ListedPullRequests> {
  // By number: a pull request updated while the pages are read can appear on two of them.
  const kept = new Map<number, PullRequestFacts>();

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const raw = await client.get(`/pulls?state=all&sort=updated&direction=desc&per_page=${PULL_REQUESTS_PER_PAGE}&page=${page}`);
    const listed = parsePullRequestPage(raw);
    if (listed.length === 0) {
      return { pullRequests: [...kept.values()], complete: true };
    }

    for (const facts of listed) {
      if (kept.has(facts.number)) {
        continue;
      }
      // Only seeing one more proves that the list is cut; exactly `count` could be all.
      if (selection.kind === 'newest' && kept.size === selection.count) {
        return { pullRequests: [...kept.values()], complete: false };
      }
      if (selection.kind === 'newest' || isInWindow(facts, selection)) {
        kept.set(facts.number, facts);
      }
    }
    if (kept.size > MAX_PULL_REQUESTS) {
      throw tooManyPullRequests(MAX_PULL_REQUESTS);
    }
    if (selection.kind === 'window' && isWholePageOlder(listed, selection)) {
      return { pullRequests: [...kept.values()], complete: true };
    }
  }
  throw tooManyPages(MAX_PAGES);
}
