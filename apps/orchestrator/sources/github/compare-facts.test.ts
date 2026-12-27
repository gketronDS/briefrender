import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Fact, FactSource } from '../../../../packages/contracts/src/brief.ts';
import type { DeliveryAssessment } from '../../../../packages/contracts/src/delivery-assessment.ts';
import { countOutcomes } from '../../../../packages/contracts/src/facts-record-check.ts';
import type { ComparedFact, FactOutcome } from '../../../../packages/contracts/src/facts-record-check.ts';
import type { RepositoryEvidence } from '../../../../packages/contracts/src/repository-evidence.ts';
import { compareFactsWithRecord } from './compare-facts.ts';
import { sampleEvidence, samplePullRequest } from './testing/sample-evidence.ts';

const HEAD_3 = 'aaaaaaa3'.padEnd(40, '0');
const MERGE_3 = 'bbbbbbb3'.padEnd(40, '0');
const HEAD_5 = 'ccccccc5'.padEnd(40, '0');
const HEAD_6 = 'ccccccc6'.padEnd(40, '0');

const evidence = sampleEvidence([
  samplePullRequest(3, { head: HEAD_3, merge: MERGE_3, atMerge: ['success', 'success'] }),
  samplePullRequest(5, { head: HEAD_5 }),
  samplePullRequest(6, { head: HEAD_6 }),
  samplePullRequest(7, { head: 'ddddddd1'.padEnd(40, '0'), atHead: ['success', 'failure'] }),
  samplePullRequest(8, { head: 'ddddddd2'.padEnd(40, '0'), atHead: ['success', 'pending'] }),
]);

function compareOne(source: FactSource, record: RepositoryEvidence = evidence): ComparedFact {
  const fact: Fact = { id: 'f_one', statement: 'What the brief says.', source };
  const [compared, ...others] = compareFactsWithRecord([fact], record);
  assert.ok(compared !== undefined && others.length === 0);
  assert.equal(compared.fact_id, 'f_one');
  assert.equal(compared.source_kind, source.kind);
  return compared;
}

type Case = [name: string, source: FactSource, outcome: FactOutcome, reason: string];

function testCases(cases: Case[]): void {
  for (const [name, source, outcome, reason] of cases) {
    test(`${source.kind}: ${name} is ${outcome}`, () => {
      const compared = compareOne(source);
      assert.equal(compared.reason, reason);
      assert.equal(compared.outcome, outcome);
    });
  }
}

testCases([
  ['any file', { kind: 'file', path: 'src/a.ts' }, 'not_compared', 'The fact cites the file "src/a.ts"; what a file holds is not in the record.'],
  ['any document', { kind: 'document', name: 'Plan \u200b' }, 'not_compared', 'The fact cites the document "Plan \\u200b"; what a document says is not in the record.'],
  ['any person', { kind: 'statement', by: 'A. Person' }, 'not_compared', 'A person said so ("A. Person"); the record cannot confirm that.'],
]);

testCases([
  ['a merge commit', { kind: 'git_commit', sha: 'BBBBBBB' }, 'consistent', 'Commit BBBBBBB is the merge commit of pull request 3, which the record lists as merged.'],
  ['a head commit', { kind: 'git_commit', sha: HEAD_5 }, 'consistent', 'Commit ccccccc50000 is the head commit of pull request 5, which the record lists as open.'],
  ['a commit the record does not know', { kind: 'git_commit', sha: '1234567' }, 'not_compared', 'The record does not know commit 1234567.'],
  ['an id that begins two commits', { kind: 'git_commit', sha: 'ccccccc' }, 'not_compared', 'The commit id ccccccc is too short: it begins more than one commit in the record; write more of its digits.'],
]);

function testRun(commit: string, failed = 0, passed = 116): FactSource {
  return { kind: 'test_run', command: 'npm test', passed, failed, commit };
}

testCases([
  ['a commit whose checks passed', testRun('bbbbbbb'), 'consistent', "The record says the checks at commit bbbbbbb passed. The fact's totals (116 passed, 0 failed) are not in the record and were not compared."],
  ['no failure where the checks failed', testRun('ddddddd1'), 'differs', 'The fact says no test failed at commit ddddddd1, and the record says the checks there did not pass.'],
  // A fact that counts a failure is never confirmed, and never contradicted, by the record's checks.
  ['three failures where the checks passed', testRun('bbbbbbb', 3), 'not_compared', 'The fact counts 3 failed tests at commit bbbbbbb, and the record says the checks there passed; these may be different runs.'],
  ['exactly one failure where the checks failed', testRun('ddddddd1', 1), 'not_compared', 'The fact counts 1 failed test at commit ddddddd1, and the record says the checks there did not pass; these may be different runs.'],
  ['a failure where a check is unfinished', testRun('ddddddd2', 1), 'not_compared', 'The fact counts 1 failed test at commit ddddddd2, and the record says the checks there had no final result; these may be different runs.'],
  ['a failure where there are no checks', testRun('aaaaaaa', 1), 'not_compared', 'The fact counts 1 failed test at commit aaaaaaa, and the record says the checks there gave no verdict; these may be different runs.'],
  ['no test at all where the checks passed', testRun('bbbbbbb', 0, 0), 'not_compared', 'The fact counts no test at commit bbbbbbb, and the record says the checks there passed; these may be different runs.'],
  ['no test at all where the checks failed', testRun('ddddddd1', 0, 0), 'not_compared', 'The fact counts no test at commit ddddddd1, and the record says the checks there did not pass; these may be different runs.'],
  ['a commit with an unfinished check', testRun('ddddddd2'), 'not_compared', 'The record has no final result for the checks at commit ddddddd2.'],
  ['a commit without checks', testRun('aaaaaaa'), 'not_compared', 'The record has no check with a verdict at commit aaaaaaa.'],
  ['a commit the record does not know', testRun('1234567'), 'not_compared', 'The record does not know commit 1234567.'],
  ['an id that begins two commits', testRun('ddddddd'), 'not_compared', 'The commit id ddddddd is too short: it begins more than one commit in the record; write more of its digits.'],
]);

test('test_run: a failed check outweighs a pass when two pull requests share the commit', () => {
  const shared = sampleEvidence([samplePullRequest(3, { head: HEAD_3, atHead: ['success'] }), samplePullRequest(5, { head: HEAD_3, atHead: ['failure'] })]);
  assert.equal(compareOne(testRun(HEAD_3), shared).outcome, 'differs');
});

test('test_run: a commit that GitHub no longer has is not compared, and never read as having no checks', () => {
  const gone = { merge_commit: null, head_commit: { commit: HEAD_3, summary: 'unavailable', unavailable_reason: 'commit_not_found', runs: [] } } as const;
  const lost = samplePullRequest(3, { head: HEAD_3, changes: { checks: { ...gone, head_commit: { ...gone.head_commit, runs: [] } } } });
  const compared = compareOne(testRun(HEAD_3), sampleEvidence([lost]));
  assert.equal(compared.outcome, 'not_compared');
  assert.equal(compared.reason, 'GitHub no longer has commit aaaaaaa30000, so what its checks said is not known.');
});

function pullRequest(number: number, state: 'open' | 'merged' | 'closed', headSha: string): FactSource {
  return { kind: 'pull_request', number, state, head_sha: headSha };
}

testCases([
  ['the same state and commit', pullRequest(3, 'merged', HEAD_3), 'agrees', 'The record says pull request 3 was merged, with the same head commit (aaaaaaa30000).'],
  ['the beginning of the same commit', pullRequest(5, 'open', 'CCCCCCC5'), 'agrees', 'The record says pull request 5 was open, with the same head commit (CCCCCCC5).'],
  ['another state', pullRequest(5, 'merged', HEAD_5), 'differs', 'The fact says pull request 5 was merged, and the record says it was open.'],
  [
    'another head commit', pullRequest(5, 'open', '1234567'), 'differs',
    `The fact says the head commit of pull request 5 was 1234567, and the record says ${HEAD_5}: the pull request may have changed after the fact was written.`,
  ],
  [
    'another state and commit', pullRequest(3, 'closed', '1234567'), 'differs',
    `The fact says pull request 3 was closed without merging, and the record says it was merged. The fact says the head commit of pull request 3 was 1234567, and the record says ${HEAD_3}: the pull request may have changed after the fact was written.`,
  ],
  ['a number that is not listed', pullRequest(412, 'merged', HEAD_3), 'not_in_record', 'The record does not list pull request 412: it covers pull requests from 21 to 24 December 2026.'],
  ['an id that begins two commits', pullRequest(5, 'open', 'ccccccc'), 'not_compared', 'The commit id ccccccc is too short: it begins more than one commit in the record; write more of its digits.'],
  // The id does not matter then: the state is different whichever commit was meant.
  ['another state, with an id that begins two commits', pullRequest(5, 'merged', 'ccccccc'), 'differs', 'The fact says pull request 5 was merged, and the record says it was open.'],
  // Two commits begin so, and neither is the head of pull request 3.
  [
    'an id that begins two other commits', pullRequest(3, 'merged', 'ccccccc'), 'differs',
    `The fact says the head commit of pull request 3 was ccccccc, and the record says ${HEAD_3}: the pull request may have changed after the fact was written.`,
  ],
]);

test('pull_request: closed without merging is the state "closed" of a fact', () => {
  const closed = samplePullRequest(9, { head: HEAD_3, changes: { state: 'closed_unmerged', closed_at: '2026-12-22T10:00:00Z' } });
  const compared = compareOne(pullRequest(9, 'closed', HEAD_3), sampleEvidence([closed]));
  assert.equal(compared.outcome, 'agrees');
  assert.equal(compared.reason, 'The record says pull request 9 was closed without merging, with the same head commit (aaaaaaa30000).');
});

test("pull_request: a listed one carries the record's own assessment, whatever the outcome", () => {
  const delivery = { number: 3, assessment: 'delivered_and_checked', sentence: 'Merged on 22 December; its 2 checks passed at the merged commit.', title_difference: null };
  assert.deepEqual(compareOne(pullRequest(3, 'merged', HEAD_3)).pull_request, delivery);
  assert.deepEqual(compareOne(pullRequest(3, 'open', HEAD_3)).pull_request, delivery);
  assert.equal(compareOne(pullRequest(412, 'merged', HEAD_3)).pull_request, null);
  assert.equal(compareOne(testRun(MERGE_3)).pull_request, null);
  assert.deepEqual(compareOne(pullRequest(3, 'merged', HEAD_3)).related_pull_requests, []);
});

test('pull_request: another title is noted and changes no outcome', () => {
  const noted = (title: string, state: 'merged' | 'open' = 'merged') => {
    const { outcome, pull_request } = compareOne({ kind: 'pull_request', number: 3, state, head_sha: HEAD_3, title });
    return { outcome, title_difference: pull_request?.title_difference };
  };
  const recorded = 'Run the tests on every change';
  assert.deepEqual(noted('Something else'), { outcome: 'agrees', title_difference: { fact: 'Something else', record: recorded } });
  assert.deepEqual(noted('Something else', 'open').outcome, 'differs');
  assert.deepEqual(noted(recorded.toLowerCase()).title_difference, { fact: recorded.toLowerCase(), record: recorded });
  assert.deepEqual(noted(`  ${recorded} `), { outcome: 'agrees', title_difference: null });
});

const ELSEWHERE = { base_branch: 'part-1', reached_default_branch: false };
const UNKNOWN_REACH = { base_branch: 'part-1', reached_default_branch: null };
const NOT_IN_MAIN = 'The record says pull request 3 was merged, but its merge commit is not in main.';

test('git_commit and test_run: a merge that is not in the default branch, or not known to be, is named on the line', () => {
  const recordWith = (changes: object) => sampleEvidence([samplePullRequest(3, { head: HEAD_3, merge: MERGE_3, atMerge: ['success'], changes })]);
  const elsewhere = recordWith(ELSEWHERE);
  // At the head commit just as at the merge commit, and also when nothing could be compared.
  for (const source of [{ kind: 'git_commit', sha: MERGE_3 }, { kind: 'git_commit', sha: HEAD_3 }, testRun(MERGE_3), testRun(HEAD_3)] as FactSource[]) {
    const compared = compareOne(source, elsewhere);
    assert.ok(compared.reason.endsWith(` ${NOT_IN_MAIN}`), compared.reason);
    assert.deepEqual(compared.related_pull_requests, [{ number: 3, assessment: 'merged_elsewhere' }]);
  }
  const unknownReach = compareOne(testRun(MERGE_3), recordWith(UNKNOWN_REACH)).reason;
  assert.ok(unknownReach.endsWith(' The record says pull request 3 was merged, but whether its merge commit is in main is not known.'), unknownReach);
  const delivered = compareOne(testRun(MERGE_3));
  assert.deepEqual(delivered.related_pull_requests, [{ number: 3, assessment: 'delivered_and_checked' }]);
  assert.ok(delivered.reason.endsWith('were not compared.'), delivered.reason);
});

test('git_commit: every pull request that shares the commit is named, each once', () => {
  // The merge of 3 made no commit of its own, so it is in the record twice.
  const shared = sampleEvidence([
    samplePullRequest(3, { head: HEAD_3, merge: HEAD_3, changes: ELSEWHERE }),
    samplePullRequest(5, { head: HEAD_3, merge: MERGE_3, changes: ELSEWHERE }),
    samplePullRequest(6, { head: HEAD_3 }),
  ]);
  const compared = compareOne({ kind: 'git_commit', sha: HEAD_3 }, shared);
  assert.deepEqual(compared.related_pull_requests.map(({ number }) => number), [3, 5, 6]);
  assert.ok(compared.reason.endsWith(' The record says pull requests 3 and 5 were merged, but their merge commits are not in main.'), compared.reason);
});

test('every fact is compared, in the order of the brief', () => {
  const facts: Fact[] = [
    { id: 'f_b', statement: 'x', source: { kind: 'statement', by: 'A. Person' } },
    { id: 'f_a', statement: 'x', source: { kind: 'git_commit', sha: MERGE_3 } },
  ];
  assert.deepEqual(compareFactsWithRecord(facts, evidence).map((fact) => [fact.fact_id, fact.outcome]), [['f_b', 'not_compared'], ['f_a', 'consistent']]);
  assert.deepEqual(compareFactsWithRecord([], evidence), []);
});

// In the sample, 3 is delivered and checked, and the others are open.
function countOf(pull_requests: number[], changes: Partial<Extract<FactSource, { kind: 'delivery_count' }>> = {}): FactSource {
  return { kind: 'delivery_count', repository: 'example-org/example-repo', collected_at: '2026-12-24T07:12:00Z', states: ['in_progress'], pull_requests, ...changes };
}

testCases([
  ['the same pull requests', countOf([8, 7, 6, 5]), 'agrees', 'The record counts the same 4 pull requests.'],
  ['none, where the record has none', countOf([], { states: ['dropped'] }), 'agrees', 'The record counts the same 0 pull requests.'],
  ['a repository name in other capitals', countOf([3], { repository: 'Example-Org/Example-Repo', states: ['delivered_and_checked'] }), 'agrees', 'The record counts the same 1 pull request.'],
  ['another repository', countOf([5, 6, 7, 8], { repository: 'example-org/other' }), 'differs', 'The fact counts pull requests of example-org/other, and the record is of example-org/example-repo.'],
  ['one that the fact left out', countOf([5, 6, 7]), 'differs', 'The fact counts 3 pull requests. The record also counts pull request 8.'],
  ['one in another state', countOf([3, 5, 6, 7, 8]), 'differs', 'The fact counts 5 pull requests. The record gives another state for pull request 3.'],
  ['one that the record does not list', countOf([5, 6, 7, 8, 9]), 'not_in_record', 'The record does not list pull request 9: it covers pull requests from 21 to 24 December 2026.'],
]);

test('delivery_count: a value that is not the number of pull requests differs', () => {
  const [compared] = compareFactsWithRecord([{ id: 'f_one', statement: 'Nine are open.', value: 9, source: countOf([5, 6, 7, 8]) }], evidence);
  assert.equal(compared?.outcome, 'differs');
  assert.equal(compared?.reason, "The fact's value is 9, and it names 4 pull requests.");
  const [asText] = compareFactsWithRecord([{ id: 'f_one', statement: 'Seven are open.', value: '7 changes', source: countOf([5, 6, 7, 8]) }], evidence);
  assert.equal(asText?.outcome, 'differs');
  assert.equal(asText?.reason, 'The fact\'s value is "7 changes", and it names 4 pull requests.');
});

test('delivery_count: a record of chosen numbers may list more, but not another state', () => {
  const chosen = { ...evidence, selection: { kind: 'numbers' as const, numbers: [3, 5, 6, 7, 8] } };
  const compared = compareOne(countOf([5, 6]), chosen);
  assert.equal(compared.outcome, 'consistent');
  assert.match(compared.reason, /^The record gives the same state for the 2 pull requests that the fact counts\. The record lists only chosen numbers, /);
  assert.deepEqual(compared.related_pull_requests.map(({ number }) => number), [5, 6]);
  assert.match(compareOne(countOf([]), chosen).reason, /^The fact counts no pull request\. /);
  const newest = { ...evidence, selection: { kind: 'newest' as const, count: 30 } };
  assert.equal(compareOne(countOf([5, 6]), newest).outcome, 'differs');
  assert.equal(compareOne(countOf([5, 6, 7, 8]), chosen).outcome, 'agrees');
  assert.equal(compareOne(countOf([3, 5]), chosen).outcome, 'differs');
});

test('delivery_count: the counted ones are related, so the totals include what their checks said', () => {
  const failing = [21, 22, 23].map((number) => samplePullRequest(number, { head: `${number}`.padEnd(40, 'a'), merge: `${number}`.padEnd(40, 'b'), atMerge: ['failure'] }));
  const record = sampleEvidence(failing);
  const states: DeliveryAssessment[] = ['delivered_checks_failing'];
  const compared = compareOne(countOf([21, 22, 23], { states }), record);
  assert.equal(countOutcomes([compared]).delivered_checks_failing, 3);
  assert.deepEqual(compareOne(countOf([21, 22], { states }), record).related_pull_requests, []);
});
