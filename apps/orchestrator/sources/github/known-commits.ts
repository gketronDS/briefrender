// The commits that a repository's record knows: the head and the merge commit of each pull
// request it lists. A fact can name one by the beginning of its id.
import type { CommitChecks, PullRequestEvidence, RepositoryEvidence } from '../../../../packages/contracts/src/repository-evidence.ts';

// Where the record mentions a commit, and the checks it read there.
export interface CommitPlace {
  role: 'merge' | 'head';
  pullRequest: PullRequestEvidence;
  checks: CommitChecks;
}

export interface KnownCommit {
  // The whole id, in lower case.
  commit: string;
  // At least one; several when pull requests share the commit.
  places: CommitPlace[];
}

export function listKnownCommits(evidence: RepositoryEvidence): KnownCommit[] {
  const placesByCommit = new Map<string, CommitPlace[]>();
  const add = (place: CommitPlace) => {
    const commit = place.checks.commit.toLowerCase();
    placesByCommit.set(commit, [...(placesByCommit.get(commit) ?? []), place]);
  };
  for (const pullRequest of evidence.pull_requests) {
    const { merge_commit: atMerge, head_commit: atHead } = pullRequest.checks;
    if (atMerge !== null) {
      add({ role: 'merge', pullRequest, checks: atMerge });
    }
    add({ role: 'head', pullRequest, checks: atHead });
  }
  return [...placesByCommit].map(([commit, places]) => ({ commit, places }));
}

export function isBeginningOf(commitId: string, commit: string): boolean {
  return commit.toLowerCase().startsWith(commitId.toLowerCase());
}

// 'too_short' when the id begins more than one commit, so that nobody can tell which is meant.
export function findCommit(knownCommits: readonly KnownCommit[], commitId: string): KnownCommit | 'unknown' | 'too_short' {
  const matches = knownCommits.filter(({ commit }) => isBeginningOf(commitId, commit));
  if (matches.length > 1) {
    return 'too_short';
  }
  return matches[0] ?? 'unknown';
}
