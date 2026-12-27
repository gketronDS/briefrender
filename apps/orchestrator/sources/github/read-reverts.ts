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
  // What it names besides that, and whether it speaks of putting something back.
  mentionsBesides: Mentions;
  putsSomethingBack: boolean;
  // Its first line, when that speaks of reverting or putting back and the message does not say what.
  vagueTitle: string | null;
}

export interface History {
  // Newest first.
  commits: HistoryCommit[];
  // False when there can be more commits than were read.
  complete: boolean;
}

// GitHub begins a merge with "Merge pull request #<number>" and ends the first line of a squash
// with "(#<number>)".
function pullRequestOf(firstLine: string): number | null {
  const match = /^Merge pull request #(\d{1,9})\b/.exec(firstLine) ?? /\(#(\d{1,9})\)$/.exec(firstLine);
  return match === null ? null : Number(match[1]);
}

// Where such a sentence ends: at a full stop, or before an empty line or the end. When it goes on,
// also on the next line, only a part may have been undone.
const SENTENCE_END = String.raw`(?:\.[ \t]*$|[ \t]*(?:\n[ \t]*\n|\n?(?![\s\S])))`;
// For a merge Git adds "reversing changes made to <id>", and with `git revert --reference` the
// title and date in brackets.
const REVERTED_COMMIT = new RegExp(
  String.raw`^This reverts commit ([0-9a-f]{7,64})(?:, reversing\nchanges made to [0-9a-f]{7,64})?(?: \([^\n]*\))?${SENTENCE_END}`,
  'gim',
);
// GitHub writes "Reverts <owner>/<name>#<number>"; people also write "Reverts #<number>".
const REVERTED_PULL_REQUEST = new RegExp(String.raw`^Reverts ([\w.-]+\/[\w.-]+)?#(\d{1,9})${SENTENCE_END}`, 'gm');

function commitsRevertedBy(message: string): string[] {
  return [...new Set([...message.matchAll(REVERTED_COMMIT)].map(([, id = '']) => id.toLowerCase()))];
}

function pullRequestsRevertedBy(message: string, { owner, name }: RepositoryName): Set<number> {
  const thisRepository = `${owner}/${name}`.toLowerCase();
  const matches = [...message.matchAll(REVERTED_PULL_REQUEST)];
  const inThisRepository = matches.filter(([, repository]) => repository === undefined || repository.toLowerCase() === thisRepository);
  return new Set(inThisRepository.map(([, , number]) => Number(number)));
}

const PUTS_BACK = /^[ \t*-]*(?:re-?appl(?:y|ies)\b|re-?land|revert "revert\b)|cherry[ -]picked from/im;
const SPEAKS_OF_REVERTING = /revert|re-?appl(?:y|ies)\b|re-?land/i;
const MAX_TITLE_LENGTH = 1000;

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
  // One sign for the end of a line, so that no pattern has to deal with the others.
  const message = commit.message.replace(/\r\n?|[\u2028\u2029]/g, '\n');
  const [title = ''] = message.split('\n', 1);
  const revertLines = message.split('\n').filter((line) => /revert/i.test(line));
  const revertedCommits = commitsRevertedBy(message);
  const revertedPullRequests = pullRequestsRevertedBy(message, repository);
  // The first line names the change by its title, and a squash repeats such titles in a list.
  const besides = message.slice(title.length).replace(REVERTED_COMMIT, '\n').replace(REVERTED_PULL_REQUEST, '\n').replace(/^[ \t*-]*Revert "[^\n]*$/gim, '');
  const saysWhat = revertedCommits.length > 0 || revertedPullRequests.size > 0;
  return {
    id: sha.toLowerCase(),
    committed_at: commit.committer.date,
    parents: parents.map((parent) => parent.sha.toLowerCase()),
    pullRequest: pullRequestOf(title),
    mentions: mentionsIn(message, repository),
    mentionsInRevertLines: mentionsIn(revertLines.join('\n'), repository),
    revertedCommits,
    revertedPullRequests,
    mentionsBesides: mentionsIn(besides, repository),
    putsSomethingBack: PUTS_BACK.test(message),
    vagueTitle: !saysWhat && SPEAKS_OF_REVERTING.test(title) ? title.slice(0, MAX_TITLE_LENGTH) : null,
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

// A change or a revert, by everything a message can call it.
interface Named {
  ids: string[];
  pullRequest: number | null;
}

function names({ shortIds, pullRequests }: Mentions, { ids, pullRequest }: Named): boolean {
  return ids.some((id) => shortIds.has(id.slice(0, SHORT_ID_LENGTH))) || (pullRequest !== null && pullRequests.has(pullRequest));
}

function namesTitle({ vagueTitle }: HistoryCommit, title: string): boolean {
  return vagueTitle?.includes(`"${title}`) ?? false;
}

// The ids of the commits that contain `id`: itself, and all that came after it.
function idsContaining(id: string, commits: HistoryCommit[]): Set<string> {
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
  const containing = new Set([id]);
  // A set also visits what is added while going through it.
  for (const each of containing) {
    for (const child of children.get(each) ?? []) {
      containing.add(child.id);
    }
  }
  return containing;
}

// The merges that brought in what `containing` belongs to: it was in what they merged, but not in
// the branch before.
function mergesThatBroughtIn(containing: Set<string>, commits: HistoryCommit[]): Set<HistoryCommit> {
  const bringsItIn = ({ parents: [before, ...broughtIn] }: HistoryCommit) => before !== undefined && !containing.has(before) && broughtIn.some((id) => containing.has(id));
  return new Set(commits.filter(bringsItIn));
}

// The commit with which a revert came into the default branch: itself, or the merge of its pull
// request. The branch goes from its newest commit back along the first parents.
function arrivalOf(revert: HistoryCommit, containing: Set<string>, commits: HistoryCommit[]): HistoryCommit {
  const byId = new Map(commits.map((commit) => [commit.id, commit]));
  const visited = new Set<HistoryCommit>();
  let arrival = revert;
  for (let commit: HistoryCommit | undefined = commits[0]; commit !== undefined && containing.has(commit.id) && !visited.has(commit); commit = byId.get(commit.parents[0] ?? '')) {
    visited.add(commit);
    arrival = commit;
  }
  return arrival;
}

function reachableFrom(startIds: string[], byId: ReadonlyMap<string, HistoryCommit>): Set<string> {
  const reachable = new Set(startIds);
  for (const id of reachable) {
    for (const parent of byId.get(id)?.parents ?? []) {
      reachable.add(parent);
    }
  }
  return reachable;
}

// The commits that a merge brought in, as far as the history has them.
function commitsBroughtInBy(merge: HistoryCommit | undefined, commits: HistoryCommit[]): HistoryCommit[] {
  if (merge === undefined || merge.parents.length < 2) {
    return [];
  }
  const byId = new Map(commits.map((commit) => [commit.id, commit]));
  const [before = '', ...broughtIn] = merge.parents;
  const wasThere = reachableFrom([before], byId);
  const cameIn = reachableFrom(broughtIn, byId);
  return commits.filter(({ id }) => cameIn.has(id) && !wasThere.has(id));
}

interface MergedChange {
  number: number;
  title: string;
  head_commit: string;
  merge_commit: string | null;
  reached_default_branch: boolean | null;
}

// Does this message say that it undoes the whole change, and nothing that could mean less?
function revertsAllOf(change: Named, merged: HistoryCommit | undefined, isWholeChange: boolean, revert: HistoryCommit, commits: HistoryCommit[]): boolean {
  const namesCommit = merged !== undefined && isWholeChange && revert.revertedCommits.some((id) => merged.id.startsWith(id));
  const namesPullRequest = change.pullRequest !== null && revert.revertedPullRequests.has(change.pullRequest);
  if (!namesCommit && !namesPullRequest) {
    return false;
  }
  // Another commit that is not in the history may have been squashed away. Then this one message
  // can hold both a revert of the change and the step that put it back.
  const knownShortIds = new Set([...change.ids, ...commits.map(({ id }) => id)].map((id) => id.slice(0, SHORT_ID_LENGTH)));
  const namesOnlyKnown = revert.revertedCommits.every((id) => knownShortIds.has(id.slice(0, SHORT_ID_LENGTH)));
  return namesOnlyKnown && !revert.putsSomethingBack && !names(revert.mentionsBesides, change);
}

// A change that was undone can be put back in many ways: by reverting the revert, its pull request
// or its merge, by a cherry-pick, or by hand. So any later message that names one of them leaves the
// answer open, and a person has to look. So does the revert of a newer pull request that no commit
// names, because that can be the one that undid the change.
function mayBePutBack(change: MergedChange, named: Named[], later: HistoryCommit[], commits: HistoryCommit[]): boolean {
  const placed = new Set(commits.map((commit) => commit.pullRequest));
  return later.some(
    (commit) =>
      named.some((each) => names(commit.mentions, each)) ||
      namesTitle(commit, change.title) ||
      [...commit.mentionsInRevertLines.pullRequests].some((number) => number > change.number && !placed.has(number)),
  );
}

// `history` is null when it could not be read.
export function findRevert(change: MergedChange, history: History | null): ChangeRevert {
  // The history is that of the default branch, so it tells nothing about a change that is not in it.
  if (history === null || change.merge_commit === null || change.reached_default_branch !== true) {
    return { state: 'unknown' };
  }
  const { commits, complete } = history;
  const mergeId = change.merge_commit.toLowerCase();
  const headId = change.head_commit.toLowerCase();
  const mergedAt = commits.findIndex(({ id }) => id === mergeId);
  const merged = commits[mergedAt];
  // Undoing one commit of a pull request may undo only a part. Inside it, its own commits can also
  // undo one another, which says nothing about the change as it was merged.
  const own = new Set(commitsBroughtInBy(merged, commits));
  const target: Named = { ids: [...new Set([mergeId, headId, ...[...own].map(({ id }) => id)])], pullRequest: change.number };
  const speaking = commits.filter(
    (commit) => commit !== merged && !own.has(commit) && (names(commit.mentionsInRevertLines, target) || namesTitle(commit, change.title)),
  );
  if (speaking.length === 0) {
    return { state: complete || merged !== undefined ? 'not_found' : 'unknown' };
  }

  // After a merge by rebasing, the change has more commits than the one that is known.
  const isWholeChange = merged !== undefined && (merged.pullRequest === change.number || (merged.parents.length > 1 && mergeId !== headId));
  // The oldest, because the merge of a revert can repeat what the revert says.
  const revert = speaking.findLast((commit) => revertsAllOf(target, merged, isWholeChange, commit, commits));
  if (revert === undefined || (merged !== undefined && commits.indexOf(revert) > mergedAt)) {
    return { state: 'unknown' };
  }
  const containing = idsContaining(revert.id, commits);
  const merges = mergesThatBroughtIn(containing, commits);
  // Any other message about reverting the change is one too many to be sure.
  const isOnlyOne = speaking.every((commit) => commit === revert || merges.has(commit));
  const named = [target, ...[revert, ...merges].map(({ id, pullRequest }) => ({ ids: [id], pullRequest }))];
  const later = commits.slice(0, commits.indexOf(revert)).filter((commit) => !merges.has(commit));
  if (!isOnlyOne || mayBePutBack(change, named, later, commits)) {
    return { state: 'unknown' };
  }
  const arrival = arrivalOf(revert, containing, commits);
  return { state: 'reverted', commit: arrival.id, committed_at: arrival.committed_at };
}
