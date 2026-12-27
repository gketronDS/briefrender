// Was a merged change undone later? GitHub does not record that. Git and GitHub's Revert button
// write it into the message of the commit that undoes the change, so the messages are read here.
import { z } from 'zod';
import { CommitIdSchema, TimestampSchema } from '../../../../packages/contracts/src/repository-evidence.ts';
import type { ChangeRevert, RepositoryName } from '../../../../packages/contracts/src/repository-evidence.ts';
import type { GitHubClient } from './github-client.ts';
import { parseReply } from './parse-reply.ts';

const COMMITS_PER_PAGE = 100;
const MAX_PAGES = 5;

const CommitPageSchema = z
  .array(z.object({ sha: CommitIdSchema, commit: z.object({ message: z.string(), committer: z.object({ date: TimestampSchema }) }) }))
  .max(COMMITS_PER_PAGE);

// A commit whose message says that it undoes others.
interface RevertingCommit {
  commit: string;
  committed_at: string;
  revertedCommits: string[];
  revertedPullRequests: number[];
}

export interface History {
  reverting: RevertingCommit[];
  // False when there are more commits than were read.
  complete: boolean;
}

// Git writes "This reverts commit <id>" at the start of a line, for a merge with ", reversing" after it.
function commitsRevertedBy(message: string): string[] {
  const matches = message.matchAll(/^This reverts commit ([0-9a-f]{64}|[0-9a-f]{40})\b/gm);
  return [...matches].map(([, commit = '']) => commit);
}

// GitHub writes "Reverts <owner>/<name>#<number>"; people also write "Reverts #<number>".
function pullRequestsRevertedBy(message: string, { owner, name }: RepositoryName): number[] {
  const thisRepository = `${owner}/${name}`.toLowerCase();
  const matches = message.matchAll(/^Reverts ([\w.-]+\/[\w.-]+)?#(\d{1,9})\b/gm);
  return [...matches]
    .filter(([, repository]) => repository === undefined || repository.toLowerCase() === thisRepository)
    .map(([, , number]) => Number(number));
}

// Reads the commits that came into the default branch since a time, newest first. The messages
// are not kept. `defaultBranch` must already have passed BranchNameSchema.
export async function readHistory(client: GitHubClient, defaultBranch: string, since: string): Promise<History> {
  const reverting: RevertingCommit[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const path = `/commits?sha=${defaultBranch}&since=${encodeURIComponent(since)}&per_page=${COMMITS_PER_PAGE}&page=${page}`;
    const replies = parseReply(CommitPageSchema, await client.get(path), 'the commits');
    for (const { sha, commit } of replies) {
      const revertedCommits = commitsRevertedBy(commit.message);
      const revertedPullRequests = pullRequestsRevertedBy(commit.message, client.repository);
      if (revertedCommits.length > 0 || revertedPullRequests.length > 0) {
        reverting.push({ commit: sha, committed_at: commit.committer.date, revertedCommits, revertedPullRequests });
      }
    }
    if (replies.length < COMMITS_PER_PAGE) {
      return { reverting, complete: true };
    }
  }
  return { reverting, complete: false };
}

// A revert can itself be reverted, which puts the change back. `seen` ends a circle of messages
// that name each other; Git makes none, but anyone can write a message.
function isUndone(commit: string, reverting: RevertingCommit[], seen: ReadonlySet<string> = new Set()): boolean {
  if (seen.has(commit)) {
    return false;
  }
  const seenNow = new Set([...seen, commit]);
  return reverting.some((later) => later.revertedCommits.includes(commit) && !isUndone(later.commit, reverting, seenNow));
}

interface MergedChange {
  number: number;
  merge_commit: string | null;
  reached_default_branch: boolean | null;
}

// `history` is null when it could not be read.
export function findRevert(change: MergedChange, history: History | null): ChangeRevert {
  const { number, merge_commit: mergeCommit, reached_default_branch: reachedDefaultBranch } = change;
  if (history === null) {
    return { state: 'unknown' };
  }
  const found = history.reverting.find(({ commit, revertedCommits, revertedPullRequests }) => {
    const namesChange = revertedPullRequests.includes(number) || (mergeCommit !== null && revertedCommits.includes(mergeCommit));
    return namesChange && !isUndone(commit, history.reverting);
  });
  if (found !== undefined) {
    return { state: 'reverted', commit: found.commit, committed_at: found.committed_at };
  }
  const wouldHaveBeenSeen = history.complete && mergeCommit !== null && reachedDefaultBranch === true;
  return { state: wouldHaveBeenSeen ? 'not_found' : 'unknown' };
}
