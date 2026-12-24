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

test('every fact is compared, in the order of the brief', () => {
  const facts: Fact[] = [
    { id: 'f_b', statement: 'x', source: { kind: 'statement', by: 'A. Person' } },
    { id: 'f_a', statement: 'x', source: { kind: 'git_commit', sha: MERGE_3 } },
  ];
  assert.deepEqual(compareFactsWithRecord(facts, evidence).map((fact) => [fact.fact_id, fact.outcome]), [['f_b', 'not_compared'], ['f_a', 'consistent']]);
  assert.deepEqual(compareFactsWithRecord([], evidence), []);
});
