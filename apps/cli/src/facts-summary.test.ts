import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ComparedFact, FactsRecordCheck } from '../../../packages/contracts/src/facts-record-check.ts';
import { countOutcomes } from '../../../packages/contracts/src/facts-record-check.ts';
import { isConfirmed, resultLine } from './facts-summary.ts';

type Outcome = ComparedFact['outcome'];
type Assessment = NonNullable<ComparedFact['pull_request']>['assessment'];

let nextNumber = 1;
function pullRequest(outcome: Outcome, assessment: Assessment = 'delivered_and_checked', sentence = 'Merged on 22 December.'): ComparedFact {
  const number = nextNumber++;
  return { fact_id: `f_pr${number}`, source_kind: 'pull_request', outcome, reason: 'The reason.', pull_request: { number, assessment, sentence } };
}

function other(source_kind: ComparedFact['source_kind'], outcome: Outcome = 'not_compared'): ComparedFact {
  return { fact_id: `f_other${nextNumber++}`, source_kind, outcome, reason: 'The reason.', pull_request: null };
}

const times = <Value>(count: number, make: () => Value) => Array.from({ length: count }, make);

function checkOf(facts: ComparedFact[], complete = true): FactsRecordCheck {
  return {
    format: 'briefrender-facts-check/1',
    fact_record: { brief_sha256: 'a'.repeat(64), deck_sha256: 'b'.repeat(64) },
    evidence: {
      repository: { host: 'github.com', owner: 'example-org', name: 'example-repo', default_branch: 'main' },
      collected_at: '2026-12-24T07:12:40.767Z',
      selection: { kind: 'window', since: '2026-12-21T00:00:00.000Z', until: '2026-12-24T23:59:59.999Z' },
      complete,
    },
    facts,
    counts: countOutcomes(facts),
  };
}

const RECORD = 'The record was collected on 24 December 2026 at 07:12 UTC and covers pull requests from 21 to 24 December 2026.';
const TOTALS = '(test totals are not in the record)';
const COMMITS = '(what a commit holds is not in the record)';

const results: [facts: ComparedFact[], isConfirmed: boolean, line: string][] = [
  [
    [...times(5, () => pullRequest('agrees')), ...times(2, () => other('test_run', 'consistent')), ...times(4, () => other('document')), other('statement')], true,
    `Facts: 5 of 12 agree with the repository's record. 2 are consistent with it ${TOTALS}. 5 were not compared (4 cite a document, 1 a person). ${RECORD}`,
  ],
  [[pullRequest('agrees')], true, `Facts: 1 of 1 agrees with the repository's record. ${RECORD}`],
  [
    [other('git_commit', 'consistent'), other('file'), pullRequest('not_in_record')], true,
    `Facts: 0 of 3 agree with the repository's record. 1 is consistent with it ${COMMITS}. 1 is not in it. 1 was not compared (1 cites a file). ${RECORD}`,
  ],
  [
    [other('git_commit', 'consistent'), other('test_run', 'consistent')], true,
    `Facts: 0 of 2 agree with the repository's record. 2 are consistent with it (test totals and what a commit holds are not in the record). ${RECORD}`,
  ],
  [
    [pullRequest('differs'), pullRequest('agrees'), other('test_run', 'differs')], false,
    `Facts: not confirmed. 2 of 3 differ from the repository's record. 1 agrees with it. ${RECORD}`,
  ],
  [[pullRequest('differs')], false, `Facts: not confirmed. 1 of 1 differs from the repository's record. ${RECORD}`],
  [
    [other('statement'), pullRequest('not_in_record'), pullRequest('not_in_record')], false,
    `Facts: Nothing was compared, so this is not a confirmation. 2 are not in the repository's record. 1 was not compared (1 cites a person). ${RECORD}`,
  ],
  [[], false, `Facts: Nothing was compared, so this is not a confirmation. ${RECORD}`],
];

for (const [facts, confirmed, line] of results) {
  test(`result: ${line.slice(0, 150)}`, () => {
    const check = checkOf(facts);
    assert.equal(resultLine(check), line);
    assert.equal(isConfirmed(check.counts), confirmed);
    assert.doesNotMatch(line, /passed/);
  });
}
