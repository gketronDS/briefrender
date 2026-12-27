// What happened to merged changes afterwards: whether they are in a release, and whether they
// were undone. Read last, because the pull requests and their checks matter more: when GitHub
// refuses anything here, the answer is 'unknown' and the collection still succeeds.
import type { ChangeRelease, ChangeRevert, Release } from '../../../../packages/contracts/src/repository-evidence.ts';
import type { GitHubClient } from './github-client.ts';
import { GitHubError } from './github-errors.ts';
import { mapWithLimit } from './map-with-limit.ts';
import type { PullRequestFacts } from './read-pull-request.ts';
import { findRelease, readReleases } from './read-releases.ts';
import { findRevert, readHistory } from './read-reverts.ts';

type CollectedFacts = PullRequestFacts & { reached_default_branch: boolean | null };
type AfterMerge = { release: ChangeRelease; revert: ChangeRevert };

export interface WithAfterMerge<Facts> {
  pullRequests: (Facts & Partial<AfterMerge>)[];
  // Null when they were not read.
  releases: Release[] | null;
}

async function unlessRefused<Result>(reading: Promise<Result>): Promise<Result | null> {
  try {
    return await reading;
  } catch (error) {
    if (error instanceof GitHubError) {
      return null;
    }
    throw error;
  }
}

// The commit of a merge is a little older than the merge time GitHub reports.
const TIME_BEFORE_MERGE_MS = 60 * 60 * 1000;

function startOfHistory(merged: CollectedFacts[]): string | null {
  const times = merged.map((facts) => facts.merged_at).filter((time) => time !== null);
  if (times.length === 0) {
    return null;
  }
  const first = times.reduce((earliest, time) => Math.min(earliest, Date.parse(time)), Infinity);
  return new Date(first - TIME_BEFORE_MERGE_MS).toISOString();
}

// Adds both answers to each merged pull request; the others stay as they are.
export async function addAfterMerge<Facts extends CollectedFacts>(
  client: GitHubClient,
  pullRequests: Facts[],
  defaultBranch: string,
  requestsAtOnce: number,
): Promise<WithAfterMerge<Facts>> {
  const since = startOfHistory(pullRequests);
  if (since === null) {
    return { pullRequests, releases: null };
  }
  const releasePage = await unlessRefused(readReleases(client));
  const history = await unlessRefused(readHistory(client, defaultBranch, since));

  const withAnswers = await mapWithLimit(pullRequests, requestsAtOnce, async (facts) => {
    if (facts.state !== 'merged') {
      return facts;
    }
    const release: ChangeRelease = (await unlessRefused(findRelease(client, facts, releasePage))) ?? { state: 'unknown' };
    return { ...facts, release, revert: findRevert(facts, history) };
  });
  return { pullRequests: withAnswers, releases: releasePage?.releases ?? null };
}
