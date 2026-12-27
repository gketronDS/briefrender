// Was a merged change undone later? GitHub does not record that. Git and GitHub's Revert button
// write it into the message of the commit that undoes the change, so the messages are read here.
import { z } from 'zod';
import { CommitIdSchema, TimestampSchema } from '../../../../packages/contracts/src/repository-evidence.ts';
import type { ChangeRevert, RepositoryName } from '../../../../packages/contracts/src/repository-evidence.ts';
import type { GitHubClient } from './github-client.ts';
import { parseReply } from './parse-reply.ts';

const COMMITS_PER_PAGE = 100;
const MAX_PAGES = 5;

const CommitReplySchema = z.object({
  sha: CommitIdSchema,
  commit: z.object({ message: z.string(), committer: z.object({ date: TimestampSchema }) }),
  parents: z.array(z.object({ sha: CommitIdSchema })),
});
const CommitPageSchema = z.array(CommitReplySchema).max(COMMITS_PER_PAGE);

// What the evidence needs to know about a commit; its message is not kept.
interface HistoryCommit {
  id: string;
  committed_at: string;
  // The first parent is where the branch was before; a merge has a second, which it brought in.
  parents: string[];
  // The pull request it says it belongs to.
  pullRequest: number | null;
  // What its message says it undoes. A commit id can be shortened.
  revertedCommits: string[];
  revertedPullRequests: number[];
}

export interface History {
  // Newest first.
  commits: HistoryCommit[];
  // False when there can be more commits than were read.
  complete: boolean;
}

// GitHub begins a merge with "Merge pull request #<number>" and ends the first line of a squash
// with "(#<number>)".
function pullRequestOf(message: string): number | null {
  const [firstLine = ''] = message.split(/\r?\n/, 1);
  const match = /^Merge pull request #(\d{1,9})\b/.exec(firstLine) ?? /\(#(\d{1,9})\)$/.exec(firstLine);
  return match === null ? null : Number(match[1]);
}

// Git writes "This reverts commit <id>", with a short id after `git revert --reference`.
function commitsRevertedBy(message: string): string[] {
  const matches = message.matchAll(/^This reverts commit ([0-9a-f]{7,64})\b/gim);
  return [...matches].map(([, id = '']) => id.toLowerCase());
}

// GitHub writes "Reverts <owner>/<name>#<number>"; people also write "Reverts #<number>". With
// more words after it, only a part may have been undone, so the line does not count.
function pullRequestsRevertedBy(message: string, { owner, name }: RepositoryName): number[] {
  const thisRepository = `${owner}/${name}`.toLowerCase();
  const matches = message.matchAll(/^Reverts ([\w.-]+\/[\w.-]+)?#(\d{1,9})\.?[ \t\r]*$/gm);
  return [...matches]
    .filter(([, repository]) => repository === undefined || repository.toLowerCase() === thisRepository)
    .map(([, , number]) => Number(number));
}

function toHistoryCommit({ sha, commit, parents }: z.output<typeof CommitReplySchema>, repository: RepositoryName): HistoryCommit {
  return {
    id: sha.toLowerCase(),
    committed_at: commit.committer.date,
    parents: parents.map((parent) => parent.sha.toLowerCase()),
    pullRequest: pullRequestOf(commit.message),
    revertedCommits: commitsRevertedBy(commit.message),
    revertedPullRequests: pullRequestsRevertedBy(commit.message, repository),
  };
}

// Reads the commits that came into the default branch since a time. `defaultBranch` must
// already have passed BranchNameSchema.
export async function readHistory(client: GitHubClient, defaultBranch: string, since: string): Promise<History> {
  const commits: HistoryCommit[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const path = `/commits?sha=${defaultBranch}&since=${encodeURIComponent(since)}&per_page=${COMMITS_PER_PAGE}&page=${page}`;
    const replies = parseReply(CommitPageSchema, await client.get(path), 'the commits');
    commits.push(...replies.map((reply) => toHistoryCommit(reply, client.repository)));
    if (replies.length < COMMITS_PER_PAGE) {
      return { commits, complete: true };
    }
  }
  return { commits, complete: false };
}

type RevertTarget = { id: string | null; pullRequest: number | null };

function saysItReverts(commit: HistoryCommit, target: RevertTarget): boolean {
  const { id, pullRequest } = target;
  const namesCommit = id !== null && commit.revertedCommits.some((revertedId) => id.startsWith(revertedId));
  const namesPullRequest = pullRequest !== null && commit.revertedPullRequests.includes(pullRequest);
  return namesCommit || namesPullRequest;
}

// Can `target` be reached from the commit `startId` by going from parent to parent?
function isReachable(startId: string | undefined, target: HistoryCommit, byId: ReadonlyMap<string, HistoryCommit>): boolean {
  const toVisit = startId === undefined ? [] : [startId];
  const visited = new Set<string>();
  while (toVisit.length > 0) {
    const id = toVisit.pop() ?? '';
    if (id === target.id) {
      return true;
    }
    if (!visited.has(id)) {
      visited.add(id);
      toVisit.push(...(byId.get(id)?.parents ?? []));
    }
  }
  return false;
}

// A revert can be reverted too, and that puts the change back. The message then names the revert,
// its pull request, or the merge that brought it in. Instead of following such a chain to its end,
// the answer is left open: a person has to look.
function mayBePutBack(revert: HistoryCommit, change: RevertTarget, { commits }: History): boolean {
  const byId = new Map(commits.map((commit) => [commit.id, commit]));
  const others = commits.filter((commit) => commit !== revert);
  const isNamed = (target: HistoryCommit) => others.some((other) => saysItReverts(other, target));
  // Another commit that is not in the history may have been squashed away. Then this one message
  // can hold both a revert of the change and the step that put it back.
  const knownIds = [change.id, ...byId.keys()].filter((id) => id !== null);
  const namesUnknownCommit = revert.revertedCommits.some((revertedId) => !knownIds.some((id) => id.startsWith(revertedId)));
  if (namesUnknownCommit || isNamed(revert)) {
    return true;
  }
  const namedMerges = commits.filter((commit) => commit.parents.length > 1 && isNamed(commit));
  return namedMerges.some(({ parents: [before, broughtIn] }) => isReachable(broughtIn, revert, byId) && !isReachable(before, revert, byId));
}

interface MergedChange {
  number: number;
  merge_commit: string | null;
  reached_default_branch: boolean | null;
}

// `history` is null when it could not be read.
export function findRevert(change: MergedChange, history: History | null): ChangeRevert {
  if (history === null) {
    return { state: 'unknown' };
  }
  const target = { id: change.merge_commit?.toLowerCase() ?? null, pullRequest: change.number };
  const reverts = history.commits.filter((commit) => saysItReverts(commit, target));
  const [latest] = reverts;
  if (latest !== undefined) {
    return reverts.some((revert) => mayBePutBack(revert, target, history))
      ? { state: 'unknown' }
      : { state: 'reverted', commit: latest.id, committed_at: latest.committed_at };
  }
  const wouldHaveBeenSeen = history.complete && change.merge_commit !== null && change.reached_default_branch === true;
  return { state: wouldHaveBeenSeen ? 'not_found' : 'unknown' };
}
