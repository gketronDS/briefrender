// A small, valid repository record for the tests that compare facts with one.
import { parseRepositoryEvidence, pullRequestId, pullRequestUrl } from '../../../../../packages/contracts/src/repository-evidence.ts';
import type { CheckOutcome, CommitChecks, PullRequestEvidence, RepositoryEvidence } from '../../../../../packages/contracts/src/repository-evidence.ts';
import { summarizeChecks } from '../summarize-checks.ts';

const REPOSITORY = { host: 'github.com', owner: 'example-org', name: 'example-repo', default_branch: 'main' } as const;
const MERGE_DAY = '2026-12-22T10:00:00Z';

export function checksAt(commit: string, outcomes: CheckOutcome[]): CommitChecks {
  const runs = outcomes.map((outcome, index) => ({ name: `check ${index}`, outcome }));
  return { commit, summary: summarizeChecks(runs), runs };
}

interface SampleOptions {
  head: string;
  // Absent for a pull request that was not merged.
  merge?: string;
  atHead?: CheckOutcome[];
  atMerge?: CheckOutcome[];
  changes?: Partial<PullRequestEvidence>;
}

// Merged into main when it has a merge commit, else open.
export function samplePullRequest(number: number, { head, merge, atHead = [], atMerge = [], changes = {} }: SampleOptions): PullRequestEvidence {
  const isMerged = merge !== undefined;
  return {
    id: pullRequestId(REPOSITORY, number),
    number,
    title: 'Run the tests on every change',
    url: pullRequestUrl(REPOSITORY, number),
    state: isMerged ? 'merged' : 'open',
    draft: false,
    created_at: '2026-12-21T09:00:00Z',
    updated_at: MERGE_DAY,
    merged_at: isMerged ? MERGE_DAY : null,
    closed_at: isMerged ? MERGE_DAY : null,
    base_branch: 'main',
    head_commit: head,
    merge_commit: merge ?? null,
    reached_default_branch: isMerged ? true : null,
    author_login: 'example-author',
    labels: [],
    checks: { merge_commit: isMerged ? checksAt(merge, atMerge) : null, head_commit: checksAt(head, atHead) },
    ...changes,
  };
}

// Read through the contract, so a test cannot rest on a record that `collect` could not write.
export function sampleEvidence(pullRequests: PullRequestEvidence[], changes: Partial<RepositoryEvidence> = {}): RepositoryEvidence {
  return parseRepositoryEvidence({
    schema_version: 1,
    repository: REPOSITORY,
    collected_at: '2026-12-24T07:12:40.767Z',
    selection: { kind: 'window', since: '2026-12-21T00:00:00.000Z', until: '2026-12-24T23:59:59.999Z' },
    complete: true,
    incomplete_reason: null,
    pull_requests: pullRequests,
    ...changes,
  });
}
