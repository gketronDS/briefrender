import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CheckOutcome, CommitChecks, PullRequestEvidence } from '../../../../packages/contracts/src/repository-evidence.ts';
import { assessDelivery } from './assess-delivery.ts';
import { summarizeChecks } from './summarize-checks.ts';

const HEAD_COMMIT = 'a'.repeat(40);
const MERGE_COMMIT = 'b'.repeat(40);

function checksAt(commit: string, outcomes: CheckOutcome[]): CommitChecks {
  const runs = outcomes.map((outcome, index) => ({ name: `check ${index}`, outcome }));
  return { commit, summary: summarizeChecks(runs), runs };
}

function pullRequest(atMerge: CheckOutcome[], changes: Partial<PullRequestEvidence> = {}, atHead: CheckOutcome[] = []): PullRequestEvidence {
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
    head_commit: HEAD_COMMIT,
    merge_commit: MERGE_COMMIT,
    reached_default_branch: true,
    author_login: 'example-author',
    labels: [],
    checks: { merge_commit: checksAt(MERGE_COMMIT, atMerge), head_commit: checksAt(HEAD_COMMIT, atHead) },
    ...changes,
  };
}

const open = { state: 'open', merged_at: null, closed_at: null, merge_commit: null, reached_default_branch: null } as const;
const dropped = { state: 'closed_unmerged', merged_at: null, merge_commit: null, reached_default_branch: null } as const;
const CONTEXT = { defaultBranch: 'main', collectedAt: '2026-04-01T08:00:00.000Z' };

const revertedOn = (committed_at: string) => ({ revert: { state: 'reverted', commit: 'c'.repeat(40), committed_at } }) as const;

const cases: [PullRequestEvidence, string, string][] = [
  [pullRequest(['success'], revertedOn('2026-03-14T10:00:00Z')), 'delivered_then_reverted', 'Merged on 12 March, then reverted on 14 March.'],
  [pullRequest(['failure'], revertedOn('2026-03-14T10:00:00Z')), 'delivered_then_reverted', 'Merged on 12 March, then reverted on 14 March.'],
  [pullRequest(['success'], { revert: { state: 'not_found' } }), 'delivered_and_checked', 'Merged on 12 March; its 1 check passed at the merged commit.'],
  [pullRequest(['success', 'success', 'success']), 'delivered_and_checked', 'Merged on 12 March; its 3 checks passed at the merged commit.'],
  [pullRequest(['success']), 'delivered_and_checked', 'Merged on 12 March; its 1 check passed at the merged commit.'],
  [
    pullRequest(['success', 'success', 'skipped']),
    'delivered_and_checked',
    'Merged on 12 March; 2 of its 3 checks passed at the merged commit and the rest were skipped or gave no verdict.',
  ],
  [
    pullRequest([], {}, ['success', 'success', 'success']),
    'delivered_checked_before_merge',
    'Merged on 12 March; its 3 checks passed on the last commit before merging; none ran on the merged result.',
  ],
  [
    pullRequest(['skipped'], {}, ['success']),
    'delivered_checked_before_merge',
    'Merged on 12 March; its 1 check passed on the last commit before merging; none ran on the merged result.',
  ],
  [
    pullRequest(['neutral'], {}, ['success']),
    'delivered_checked_before_merge',
    'Merged on 12 March; its 1 check passed on the last commit before merging; none gave a verdict on the merged result.',
  ],
  [
    pullRequest(['success'], {}, ['success', 'failure']),
    'delivered_checks_failing',
    'Merged on 12 March, but 1 of its 2 checks did not pass on the last commit before merging.',
  ],
  [
    pullRequest(['failure', 'pending'], {}, ['success', 'failure', 'failure']),
    'delivered_checks_failing',
    'Merged on 12 March, but 1 of its 2 checks did not pass at the merged commit and 2 of its 3 checks did not pass on the last commit before merging.',
  ],
  [
    pullRequest(['success'], {}, ['success', 'pending']),
    'delivered_checks_pending',
    'Merged on 12 March, but 1 of its 2 checks had no result yet on the last commit before merging.',
  ],
  [pullRequest(['success', 'failure']), 'delivered_checks_failing', 'Merged on 12 March, but 1 of its 2 checks did not pass at the merged commit.'],
  [pullRequest(['failure']), 'delivered_checks_failing', 'Merged on 12 March, but its 1 check did not pass at the merged commit.'],
  [pullRequest(['success', 'pending']), 'delivered_checks_pending', 'Merged on 12 March, but 1 of its 2 checks had no result yet at the merged commit.'],
  [
    pullRequest(['success', 'unknown']),
    'delivered_checks_pending',
    'Merged on 12 March, but 1 of its 2 checks ended with a result that is not recognised at the merged commit.',
  ],
  [
    pullRequest(['pending'], {}, ['success', 'unknown']),
    'delivered_checks_pending',
    'Merged on 12 March, but its 1 check had no result yet at the merged commit and 1 of its 2 checks ended with a result that is not recognised on the last commit before merging.',
  ],
  [pullRequest([]), 'delivered_unchecked', 'Merged on 12 March; no checks were found for it.'],
  [pullRequest(['skipped']), 'delivered_unchecked', 'Merged on 12 March; no check gave a verdict on it.'],
  [
    pullRequest(['success'], { base_branch: 'feature/part-1', reached_default_branch: false }),
    'merged_elsewhere',
    'Merged into feature/part-1 on 12 March; its merge commit is not in main.',
  ],
  [
    pullRequest(['success'], { base_branch: 'feature/part-1', reached_default_branch: null }),
    'merged_reach_unknown',
    'Merged into feature/part-1 on 12 March; whether its merge commit is in main is not known.',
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

test('a merge with no commit of its own is counted once', () => {
  const same = checksAt(MERGE_COMMIT, ['success', 'failure']);
  const evidence = pullRequest([], { head_commit: MERGE_COMMIT, checks: { merge_commit: same, head_commit: same } });
  assert.equal(assessDelivery(evidence, CONTEXT).sentence, 'Merged on 12 March, but 1 of its 2 checks did not pass at the merged commit.');
});

test('with no merge commit to look at, the sentence does not say that nothing ran there', () => {
  const evidence = pullRequest([], { merge_commit: null, checks: { merge_commit: null, head_commit: checksAt(HEAD_COMMIT, ['success']) } });
  assert.deepEqual(assessDelivery(evidence, CONTEXT), {
    assessment: 'delivered_checked_before_merge',
    sentence: 'Merged on 12 March; its 1 check passed on the last commit before merging; GitHub names no merged commit to look at.',
  });
});

test('checks that cannot be read are never a pass, and a known failure still counts', () => {
  const gone = (commit: string) => ({ commit, summary: 'unavailable' as const, unavailable_reason: 'commit_not_found' as const, runs: [] });
  const goneAtMerge = (atHead: CheckOutcome[]) => pullRequest([], { checks: { merge_commit: gone(MERGE_COMMIT), head_commit: checksAt(HEAD_COMMIT, atHead) } });
  assert.deepEqual(assessDelivery(goneAtMerge(['success']), CONTEXT), {
    assessment: 'delivered_checks_unavailable',
    sentence: 'Merged on 12 March, but GitHub no longer has the merged commit, so what its checks said is not known.',
  });
  assert.equal(assessDelivery(goneAtMerge(['failure']), CONTEXT).assessment, 'delivered_checks_failing');
  const goneAtHead = pullRequest([], { checks: { merge_commit: checksAt(MERGE_COMMIT, ['success']), head_commit: gone(HEAD_COMMIT) } });
  assert.match(assessDelivery(goneAtHead, CONTEXT).sentence, /no longer has the last commit before merging, so/);
  const bothGone = pullRequest([], { checks: { merge_commit: gone(MERGE_COMMIT), head_commit: gone(HEAD_COMMIT) } });
  assert.match(assessDelivery(bothGone, CONTEXT).sentence, /no longer has the merged commit or the last commit before merging, so/);
});

test('the day is the UTC day', () => {
  const lateInTheDay = pullRequest([], { merged_at: '2026-12-31T23:59:59Z' });
  assert.equal(assessDelivery(lateInTheDay, CONTEXT).sentence, 'Merged on 31 December; no checks were found for it.');
});

test('the year is given when it is not the year of the collection', () => {
  const sentenceOf = (evidence: PullRequestEvidence, collectedAt = CONTEXT.collectedAt) => assessDelivery(evidence, { ...CONTEXT, collectedAt }).sentence;
  const earlier = { merged_at: '2019-03-12T10:00:00Z', closed_at: '2019-03-12T10:00:00Z' };
  assert.equal(sentenceOf(pullRequest([], earlier)), 'Merged on 12 March 2019; no checks were found for it.');
  assert.equal(sentenceOf(pullRequest([], { ...dropped, closed_at: earlier.closed_at })), 'Closed on 12 March 2019 without being merged.');
  const elsewhere = { ...earlier, base_branch: 'old', reached_default_branch: false };
  assert.equal(sentenceOf(pullRequest([], elsewhere)), 'Merged into old on 12 March 2019; its merge commit is not in main.');
  // Both years are UTC years, so a few hours around New Year decide it.
  const newYear = pullRequest([], { merged_at: '2026-12-31T23:59:59Z' });
  assert.match(sentenceOf(newYear, '2027-01-01T00:00:00.000Z'), /31 December 2026/);
});
