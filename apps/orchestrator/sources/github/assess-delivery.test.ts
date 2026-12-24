import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CheckOutcome, PullRequestEvidence } from '../../../../packages/contracts/src/repository-evidence.ts';
import { assessDelivery } from './assess-delivery.ts';
import { summarizeChecks } from './summarize-checks.ts';

const MERGE_COMMIT = 'b'.repeat(40);

function pullRequest(outcomes: CheckOutcome[], changes: Partial<PullRequestEvidence> = {}): PullRequestEvidence {
  const runs = outcomes.map((outcome, index) => ({ name: `check ${index}`, outcome }));
  return {
    id: 'github:example-org/example-repo#3',
    number: 3,
    title: 'Run the tests on every change',
    url: 'https://github.com/example-org/example-repo/pull/3',
    state: 'merged',
    draft: false,
    created_at: '2026-03-10T09:00:00Z',
    updated_at: '2026-03-12T10:00:00Z',
    merged_at: '2026-03-12T10:00:00Z',
    closed_at: '2026-03-12T10:00:00Z',
    base_branch: 'main',
    head_commit: 'a'.repeat(40),
    merge_commit: MERGE_COMMIT,
    reached_default_branch: true,
    author_login: 'example-author',
    labels: [],
    checks: { commit: MERGE_COMMIT, commit_kind: 'merge_commit', summary: summarizeChecks(runs), runs },
    ...changes,
  };
}

function readAtHead(outcomes: CheckOutcome[]): PullRequestEvidence {
  const merged = pullRequest(outcomes);
  return { ...merged, checks: { ...merged.checks, commit: merged.head_commit, commit_kind: 'head_commit' } };
}

const open = { state: 'open', merged_at: null, closed_at: null, merge_commit: null, reached_default_branch: null } as const;
const dropped = { state: 'closed_unmerged', merged_at: null, merge_commit: null, reached_default_branch: null } as const;
const CONTEXT = { defaultBranch: 'main' };

const cases: [PullRequestEvidence, string, string][] = [
  [pullRequest(['success', 'success', 'success']), 'delivered_and_checked', 'Merged on 12 March; its 3 checks passed at the merged commit.'],
  [pullRequest(['success']), 'delivered_and_checked', 'Merged on 12 March; its 1 check passed at the merged commit.'],
  [
    pullRequest(['success', 'success', 'skipped']),
    'delivered_and_checked',
    'Merged on 12 March; 2 of its 3 checks passed at the merged commit and the rest were skipped or gave no verdict.',
  ],
  [
    readAtHead(['success', 'success']),
    'delivered_and_checked',
    'Merged on 12 March; its 2 checks passed on the last commit before the merge, not at the merged commit.',
  ],
  [pullRequest(['success', 'failure']), 'delivered_checks_failing', 'Merged on 12 March, but 1 of its 2 checks did not pass at the merged commit.'],
  [pullRequest(['success', 'pending']), 'delivered_checks_pending', 'Merged on 12 March, but 1 of its 2 checks had no result yet at the merged commit.'],
  [pullRequest([]), 'delivered_unchecked', 'Merged on 12 March; no checks were found for it.'],
  [pullRequest(['skipped']), 'delivered_unchecked', 'Merged on 12 March; no check gave a verdict on it.'],
  [
    pullRequest(['success'], { base_branch: 'feature/part-1', reached_default_branch: false }),
    'merged_elsewhere',
    'Merged into feature/part-1 on 12 March; that branch has not reached main.',
  ],
  [
    pullRequest(['success'], { base_branch: 'feature/part-1', reached_default_branch: null }),
    'merged_reach_unknown',
    'Merged into feature/part-1 on 12 March; whether that branch has reached main is not known.',
  ],
  [
    pullRequest(['success'], { base_branch: 'feature/part-1', reached_default_branch: true }),
    'delivered_and_checked',
    'Merged on 12 March; its 1 check passed at the merged commit.',
  ],
  [pullRequest(['success'], open), 'in_progress', 'Still in progress; it has not been merged.'],
  [pullRequest(['success'], { ...open, draft: true }), 'in_progress', 'Still in progress as a draft; it has not been merged.'],
  [pullRequest(['success'], dropped), 'dropped', 'Closed on 12 March without being merged.'],
];
for (const [evidence, expectedAssessment, expectedSentence] of cases) {
  test(`${expectedAssessment}: ${expectedSentence}`, () => {
    assert.deepEqual(assessDelivery(evidence, CONTEXT), { assessment: expectedAssessment, sentence: expectedSentence });
  });
}

test('the day is the UTC day', () => {
  const lateInTheDay = pullRequest([], { merged_at: '2026-12-31T23:59:59Z' });
  assert.equal(assessDelivery(lateInTheDay, CONTEXT).sentence, 'Merged on 31 December; no checks were found for it.');
});
