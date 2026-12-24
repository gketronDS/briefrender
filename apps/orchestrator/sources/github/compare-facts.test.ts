import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Fact, FactSource } from '../../../../packages/contracts/src/brief.ts';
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
  ['an id that begins two commits', { kind: 'git_commit', sha: 'ccccccc' }, 'not_compared', 'The commit id ccccccc is too short: it begins more than one commit in the record.'],
]);

function testRun(commit: string, failed = 0): FactSource {
  return { kind: 'test_run', command: 'npm test', passed: 116, failed, commit };
}

testCases([
  ['a commit whose checks passed', testRun('bbbbbbb'), 'consistent', "The record says the checks at commit bbbbbbb passed. The fact's totals (116 passed, 0 failed) are not in the record and were not compared."],
  ['no failure where the checks failed', testRun('ddddddd1'), 'differs', 'The fact says no test failed at commit ddddddd1, and the record says the checks there did not pass.'],
  ['a failure where the checks failed', testRun('ddddddd1', 2), 'not_compared', 'The fact says 2 tests failed at commit ddddddd1, and the record says the checks there did not pass; which tests failed is not in the record.'],
  ['a commit with an unfinished check', testRun('ddddddd2'), 'not_compared', 'The record has no final result for the checks at commit ddddddd2.'],
  ['a commit without checks', testRun('aaaaaaa'), 'not_compared', 'The record has no check with a verdict at commit aaaaaaa.'],
  ['a commit the record does not know', testRun('1234567'), 'not_compared', 'The record does not know commit 1234567.'],
  ['an id that begins two commits', testRun('ddddddd'), 'not_compared', 'The commit id ddddddd is too short: it begins more than one commit in the record.'],
]);

test('test_run: a failed check outweighs a pass when two pull requests share the commit', () => {
  const shared = sampleEvidence([samplePullRequest(3, { head: HEAD_3, atHead: ['success'] }), samplePullRequest(5, { head: HEAD_3, atHead: ['failure'] })]);
  assert.equal(compareOne(testRun(HEAD_3), shared).outcome, 'differs');
});

test('every fact is compared, in the order of the brief', () => {
  const facts: Fact[] = [
    { id: 'f_b', statement: 'x', source: { kind: 'statement', by: 'A. Person' } },
    { id: 'f_a', statement: 'x', source: { kind: 'git_commit', sha: MERGE_3 } },
  ];
  assert.deepEqual(compareFactsWithRecord(facts, evidence).map((fact) => [fact.fact_id, fact.outcome]), [['f_b', 'not_compared'], ['f_a', 'consistent']]);
  assert.deepEqual(compareFactsWithRecord([], evidence), []);
});
