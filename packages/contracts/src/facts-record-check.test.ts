import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countOutcomes, FactsRecordCheckSchema } from './facts-record-check.ts';
import type { ComparedFact } from './facts-record-check.ts';

function comparedPullRequest(factId: string, number: number, assessment: string, outcome = 'agrees'): ComparedFact {
  const pullRequest = { number, assessment, sentence: 'A sentence about it.', title_difference: null };
  return { fact_id: factId, source_kind: 'pull_request', outcome, reason: 'why', pull_request: pullRequest, related_pull_requests: [] } as ComparedFact;
}

const DELIVERED = comparedPullRequest('f_one', 1, 'delivered_and_checked');
const FROM_A_PERSON: ComparedFact = { fact_id: 'f_two', source_kind: 'statement', outcome: 'not_compared', reason: 'why', pull_request: null, related_pull_requests: [] };

function checkOf(facts: ComparedFact[]) {
  return {
    format: 'briefrender-facts-check/1',
    fact_record: { brief_sha256: 'a'.repeat(64), deck_sha256: 'b'.repeat(64) },
    evidence: {
      repository: { host: 'github.com', owner: 'example-org', name: 'example-repo', default_branch: 'main' },
      collected_at: '2026-04-01T08:00:00.000Z',
      selection: { kind: 'window', since: '2026-03-01T00:00:00.000Z', until: null },
      complete: true,
    },
    facts,
    counts: countOutcomes(facts),
  };
}

test('accepts a check whose counts follow from its facts', () => {
  const check = checkOf([DELIVERED, FROM_A_PERSON]);
  assert.deepEqual(FactsRecordCheckSchema.parse(check), check);
});

test('counts every outcome, and the ones that merged without being delivered and checked', () => {
  const counts = countOutcomes([
    DELIVERED,
    comparedPullRequest('f_a', 2, 'merged_elsewhere'),
    comparedPullRequest('f_b', 3, 'merged_reach_unknown'),
    comparedPullRequest('f_c', 4, 'delivered_checks_failing'),
    comparedPullRequest('f_d', 5, 'delivered_checks_pending'),
    // A second fact about pull request 4 is not a second pull request.
    comparedPullRequest('f_e', 4, 'delivered_checks_failing'),
    // A fact that differs is reported for that, and not counted here.
    comparedPullRequest('f_f', 6, 'merged_elsewhere', 'differs'),
    comparedPullRequest('f_g', 7, 'delivered_unchecked'),
    comparedPullRequest('f_i', 9, 'delivered_checks_unavailable'),
    comparedPullRequest('f_j', 10, 'delivered_then_reverted'),
    comparedPullRequest('f_h', 8, 'delivered_checked_before_merge'),
    FROM_A_PERSON,
  ]);
  assert.deepEqual(counts, {
    facts: 12, agrees: 10, differs: 1, not_in_record: 0, consistent: 0, not_compared: 1,
    merged_not_known_in_default_branch: 2, delivered_then_reverted: 1, delivered_checks_failing: 1, delivered_checks_pending: 1,
    delivered_checks_unavailable: 1, delivered_unchecked: 1, delivered_checked_before_merge: 1, titles_that_differ: 0, pull_request_facts_not_compared: 0,
  });
});

test('counts a pull request once, whether a fact cites it or one of its commits', () => {
  const aboutCommit = (factId: string, outcome: ComparedFact['outcome'], ...numbers: number[]): ComparedFact => {
    const related_pull_requests = numbers.map((number) => ({ number, assessment: 'merged_elsewhere' as const }));
    return { fact_id: factId, source_kind: 'test_run', outcome, reason: 'why', pull_request: null, related_pull_requests };
  };
  const facts = [
    comparedPullRequest('f_a', 2, 'merged_elsewhere'),
    aboutCommit('f_b', 'consistent', 2, 3),
    // The fact leans on the pull request however its own comparison ended.
    aboutCommit('f_c', 'not_compared', 4),
  ];
  assert.equal(countOutcomes(facts).merged_not_known_in_default_branch, 3);
});

test('counts apart the pull request facts that could not be compared', () => {
  const counts = countOutcomes([comparedPullRequest('f_a', 2, 'in_progress', 'not_compared'), DELIVERED, FROM_A_PERSON]);
  assert.deepEqual([counts.not_compared, counts.pull_request_facts_not_compared], [2, 1]);
});

test('counts the facts whose title is not the one of the record, whatever their outcome', () => {
  const title_difference = { fact: 'One title', record: 'Another' };
  const [agrees, differs] = [comparedPullRequest('f_a', 2, 'in_progress'), comparedPullRequest('f_b', 3, 'in_progress', 'differs')];
  const retitled = [agrees, differs].map((fact) => ({ ...fact, pull_request: { ...fact.pull_request, title_difference } }) as ComparedFact);
  assert.equal(countOutcomes([DELIVERED, ...retitled]).titles_that_differ, 2);
});

const changedCounts = { ...countOutcomes([DELIVERED]), agrees: 2 };
const refused: [name: string, value: object][] = [
  ['another format', { ...checkOf([DELIVERED]), format: 'briefrender-facts-check/2' }],
  ['counts that do not follow from the facts', { ...checkOf([DELIVERED]), counts: changedCounts }],
  ['the same fact twice', checkOf([DELIVERED, DELIVERED])],
  ['an outcome of its own', checkOf([{ ...FROM_A_PERSON, outcome: 'passed' } as unknown as ComparedFact])],
  ['an unknown field', { ...checkOf([DELIVERED]), verified: true }],
];

for (const [name, value] of refused) {
  test(`refuses ${name}`, () => {
    assert.equal(FactsRecordCheckSchema.safeParse(value).success, false);
  });
}
