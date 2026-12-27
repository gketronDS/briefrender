// Pages through a repository's pull requests, newest update first, and keeps the newest ones or
// those inside a time window. Page numbers are counted here; the Link header of a reply is ignored.
import { MAX_PULL_REQUESTS, isInWindow } from '../../../../packages/contracts/src/repository-evidence.ts';
import type { TimeWindow } from '../../../../packages/contracts/src/repository-evidence.ts';
import type { GitHubClient } from './github-client.ts';
import { tooManyPages, tooManyPullRequests } from './github-errors.ts';
import { PULL_REQUESTS_PER_PAGE, parsePullRequestPage } from './read-pull-request.ts';
import type { PullRequestFacts } from './read-pull-request.ts';

const MAX_PAGES = 10;
// GitHub puts every description into the list and cannot be asked to leave them out. One holds
// at most 65,536 characters of up to 4 bytes, so a page of 100 can take 26 MB, and more where
// characters are escaped. The descriptions are dropped as soon as a page is read, and only one
// page is read at a time.
const MAX_PAGE_BYTES = 50_000_000;

export type ListSelection = { kind: 'newest'; count: number } | ({ kind: 'window' } & TimeWindow);

export interface ListedPullRequests {
  pullRequests: PullRequestFacts[];
  // False when there are more than the newest that were asked for.
  complete: boolean;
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
    const path = `/pulls?state=all&sort=updated&direction=desc&per_page=${PULL_REQUESTS_PER_PAGE}&page=${page}`;
    const raw = await client.get(path, undefined, MAX_PAGE_BYTES);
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
