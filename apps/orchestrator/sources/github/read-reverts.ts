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

// The start of a commit id: at least this much is written when an id is shortened.
const SHORT_ID_LENGTH = 7;

// Everything a message names, whatever it says about it.
interface Mentions {
  shortIds: Set<string>;
  pullRequests: Set<number>;
}

// What the evidence needs to know about a commit; its message is not kept.
interface HistoryCommit {
  id: string;
  committed_at: string;
  // The first parent is where the branch was before; a merge has a second, which it brought in.
  parents: string[];
  // The pull request it says it belongs to.
  pullRequest: number | null;
  mentions: Mentions;
  // Only what is named in a line that speaks of reverting.
  mentionsInRevertLines: Mentions;
  // What it says, in the words of Git or GitHub, that it undoes as a whole. An id can be shortened.
  revertedCommits: string[];
  revertedPullRequests: Set<number>;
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

// Git ends the sentence after the id, goes on with ", reversing changes made to" for a merge, or
// adds the title and date in brackets (`git revert --reference`). With other words after it, only
// a part may have been undone.
function commitsRevertedBy(message: string): string[] {
  const matches = message.matchAll(/^This reverts commit ([0-9a-f]{7,64})(?:, reversing\b|(?: \([^\n]*\))?\.?[ \t\r]*$)/gim);
  return [...new Set([...matches].map(([, id = '']) => id.toLowerCase()))];
}

// GitHub writes "Reverts <owner>/<name>#<number>"; people also write "Reverts #<number>".
function pullRequestsRevertedBy(message: string, { owner, name }: RepositoryName): Set<number> {
  const thisRepository = `${owner}/${name}`.toLowerCase();
  const matches = message.matchAll(/^Reverts ([\w.-]+\/[\w.-]+)?#(\d{1,9})\.?[ \t\r]*$/gm);
  const inThisRepository = [...matches].filter(([, repository]) => repository === undefined || repository.toLowerCase() === thisRepository);
  return new Set(inThisRepository.map(([, , number]) => Number(number)));
}

function mentionsIn(text: string, { owner, name }: RepositoryName): Mentions {
  const thisRepository = `${owner}/${name}`.toLowerCase();
  const shortIds = new Set<string>();
  for (const [id] of text.matchAll(/\b[0-9a-f]{7,64}\b/gi)) {
    shortIds.add(id.slice(0, SHORT_ID_LENGTH).toLowerCase());
  }
  const pullRequests = new Set<number>();
  for (const match of text.matchAll(/(?:#|\/pull\/)(\d{1,9})\b/g)) {
    // "other/repository#12" is about another repository.
    const before = text.slice(Math.max(0, match.index - thisRepository.length), match.index);
    const isElsewhere = match[0].startsWith('#') && /[\w.-]$/.test(before) && before.toLowerCase() !== thisRepository;
    if (!isElsewhere) {
      pullRequests.add(Number(match[1]));
    }
  }
  return { shortIds, pullRequests };
}

function toHistoryCommit({ sha, commit, parents }: z.output<typeof CommitReplySchema>, repository: RepositoryName): HistoryCommit {
  const revertLines = commit.message.split('\n').filter((line) => /revert/i.test(line));
  return {
    id: sha.toLowerCase(),
    committed_at: commit.committer.date,
    parents: parents.map((parent) => parent.sha.toLowerCase()),
    pullRequest: pullRequestOf(commit.message),
    mentions: mentionsIn(commit.message, repository),
    mentionsInRevertLines: mentionsIn(revertLines.join('\n'), repository),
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

// A pull request, one of its commits, or both.
interface Named {
  id: string | null;
  pullRequest: number | null;
}

function names({ shortIds, pullRequests }: Mentions, { id, pullRequest }: Named): boolean {
  return (id !== null && shortIds.has(id.slice(0, SHORT_ID_LENGTH))) || (pullRequest !== null && pullRequests.has(pullRequest));
}

// The merges that brought `commit` into the branch: it can be reached from what they merged, but
// not from where the branch was before.
function mergesThatBroughtIn(commit: HistoryCommit, commits: HistoryCommit[]): Set<HistoryCommit> {
  const children = new Map<string, HistoryCommit[]>();
  for (const child of commits) {
    for (const parent of child.parents) {
      const known = children.get(parent);
      if (known === undefined) {
        children.set(parent, [child]);
      } else {
        known.push(child);
      }
    }
  }
  const containing = new Set([commit.id]);
  // A set also visits what is added while going through it.
  for (const id of containing) {
    for (const child of children.get(id) ?? []) {
      containing.add(child.id);
    }
  }
  const bringsItIn = ({ parents: [before, ...broughtIn] }: HistoryCommit) => before !== undefined && !containing.has(before) && broughtIn.some((id) => containing.has(id));
  return new Set(commits.filter(bringsItIn));
}

interface MergedChange {
  number: number;
  merge_commit: string | null;
  reached_default_branch: boolean | null;
}

// Does this message say that it undoes the whole change, and nothing that could undo that again?
function revertsAllOf(change: Named, revert: HistoryCommit, { commits }: History): boolean {
  const merged = commits.find((commit) => commit.id === change.id);
  // After a merge by rebasing, the change has more commits than the one that is known.
  const isWholeChange = merged !== undefined && (merged.pullRequest === change.pullRequest || merged.parents.length > 1);
  const { id, pullRequest } = change;
  const namesCommit = id !== null && revert.revertedCommits.some((revertedId) => id.startsWith(revertedId));
  const namesPullRequest = pullRequest !== null && revert.revertedPullRequests.has(pullRequest);
  if (!namesPullRequest && !(namesCommit && isWholeChange)) {
    return false;
  }
  // Another commit that is not in the history may have been squashed away. Then this one message
  // can hold both a revert of the change and the step that put it back.
  const knownShortIds = new Set([id, ...commits.map((commit) => commit.id)].map((known) => known?.slice(0, SHORT_ID_LENGTH)));
  return revert.revertedCommits.every((revertedId) => knownShortIds.has(revertedId.slice(0, SHORT_ID_LENGTH)));
}

// A change that was undone can be put back in many ways: by reverting the revert, its pull request
// or its merge, by a cherry-pick, or by hand. So any later message that names one of them leaves the
// answer open, and a person has to look. So does the revert of a newer pull request that no commit
// names, because that can be the one that undid the change.
function mayBePutBack(change: Named & { pullRequest: number }, revert: HistoryCommit, merges: Set<HistoryCommit>, commits: HistoryCommit[]): boolean {
  const placed = new Set(commits.map((commit) => commit.pullRequest));
  const named: Named[] = [change, revert, ...merges];
  const later = commits.slice(0, commits.indexOf(revert)).filter((commit) => !merges.has(commit));
  return later.some(
    ({ mentions, mentionsInRevertLines }) =>
      named.some((each) => names(mentions, each)) || [...mentionsInRevertLines.pullRequests].some((number) => number > change.pullRequest && !placed.has(number)),
  );
}

// `history` is null when it could not be read.
export function findRevert(change: MergedChange, history: History | null): ChangeRevert {
  if (history === null) {
    return { state: 'unknown' };
  }
  const { commits, complete } = history;
  const target = { id: change.merge_commit?.toLowerCase() ?? null, pullRequest: change.number };
  const mergedAt = commits.findIndex((commit) => commit.id === target.id);
  const speaking = commits.filter((commit) => commit.id !== target.id && names(commit.mentionsInRevertLines, target));

  if (speaking.length === 0) {
    const reachesMerge = complete || mergedAt !== -1;
    const wouldHaveBeenSeen = reachesMerge && target.id !== null && change.reached_default_branch === true;
    return { state: wouldHaveBeenSeen ? 'not_found' : 'unknown' };
  }
  const revert = speaking.find((commit) => revertsAllOf(target, commit, history));
  const isLater = revert !== undefined && (mergedAt === -1 || commits.indexOf(revert) < mergedAt);
  if (!isLater) {
    return { state: 'unknown' };
  }
  const merges = mergesThatBroughtIn(revert, commits);
  // The merge of the revert repeats its title. Any other message about reverting the change is
  // one too many to be sure.
  const isOnlyOne = speaking.every((commit) => commit === revert || merges.has(commit));
  return isOnlyOne && !mayBePutBack(target, revert, merges, commits)
    ? { state: 'reverted', commit: revert.id, committed_at: revert.committed_at }
    : { state: 'unknown' };
}
