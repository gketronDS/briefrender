import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ComparedFact, FactsRecordCheck } from '../../../packages/contracts/src/facts-record-check.ts';
import { countOutcomes } from '../../../packages/contracts/src/facts-record-check.ts';
import { collectHint, factLine, isConfirmed, resultLine } from './facts-summary.ts';

type Outcome = ComparedFact['outcome'];
type Assessment = NonNullable<ComparedFact['pull_request']>['assessment'];

let nextNumber = 1;
function pullRequest(outcome: Outcome, assessment: Assessment = 'delivered_and_checked', sentence = 'Merged on 22 December.'): ComparedFact {
  const number = nextNumber++;
  return { fact_id: `f_pr${number}`, source_kind: 'pull_request', outcome, reason: 'The reason.', pull_request: { number, assessment, sentence, title_difference: null }, related_pull_requests: [] };
}

function other(source_kind: ComparedFact['source_kind'], outcome: Outcome = 'not_compared'): ComparedFact {
  return { fact_id: `f_other${nextNumber++}`, source_kind, outcome, reason: 'The reason.', pull_request: null, related_pull_requests: [] };
}

function retitled(fact: ComparedFact, title = 'One title', record = 'Another'): ComparedFact {
  return { ...fact, pull_request: fact.pull_request && { ...fact.pull_request, title_difference: { fact: title, record } } };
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
    [other('git_commit', 'consistent'), other('file')], true,
    `Facts: 0 of 2 agree with the repository's record. 1 is consistent with it ${COMMITS}. 1 was not compared (1 cites a file). ${RECORD}`,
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
  [[other('statement')], false, `Facts: Nothing was compared, so this is not a confirmation. 1 was not compared (1 cites a person). ${RECORD}`],
  // One pull request that the record does not list is enough, whatever else agrees.
  [
    [pullRequest('agrees'), pullRequest('not_in_record')], false,
    `Facts: not confirmed. 1 of 2 cites a pull request that the repository's record does not list. 1 agrees with it. ${RECORD}`,
  ],
  [
    [pullRequest('differs'), pullRequest('not_in_record'), pullRequest('not_in_record'), other('git_commit', 'consistent')], false,
    "Facts: not confirmed. 1 of 4 differs from the repository's record. 2 cite a pull request that it does not list. " + `1 is consistent with it ${COMMITS}. ${RECORD}`,
  ],
  [
    [other('statement'), pullRequest('not_in_record'), pullRequest('not_in_record')], false,
    "Facts: not confirmed. 2 of 3 cite a pull request that the repository's record does not list. Nothing was compared, so this is not a confirmation. " +
      `1 was not compared (1 cites a person). ${RECORD}`,
  ],
  // So is one that could not be compared. It is not named again among the facts of other kinds.
  [
    [pullRequest('agrees'), pullRequest('not_compared'), other('document')], false,
    "Facts: not confirmed. 1 of 3 cites a pull request that could not be compared with the repository's record, because its commit id is too short. " +
      `1 agrees with it. 1 was not compared (1 cites a document). ${RECORD}`,
  ],
  [
    [pullRequest('differs'), pullRequest('not_in_record'), pullRequest('not_compared'), pullRequest('not_compared')], false,
    "Facts: not confirmed. 1 of 4 differs from the repository's record. 1 cites a pull request that it does not list. " +
      `2 cite a pull request that could not be compared with it, because its commit id is too short. ${RECORD}`,
  ],
  [
    [pullRequest('not_compared')], false,
    "Facts: not confirmed. 1 of 1 cites a pull request that could not be compared with the repository's record, because its commit id is too short. " +
      `Nothing was compared, so this is not a confirmation. ${RECORD}`,
  ],
  [[], false, `Facts: Nothing was compared, so this is not a confirmation. ${RECORD}`],
  // One clause for each, always in this order and only when there is something to count.
  [
    [
      pullRequest('agrees', 'delivered_checked_before_merge'), pullRequest('agrees', 'delivered_unchecked'), pullRequest('agrees', 'delivered_checks_pending'),
      pullRequest('agrees', 'delivered_checks_failing'), pullRequest('agrees', 'merged_elsewhere'),
    ], true,
    "Facts: 5 of 5 agree with the repository's record. 1 merged pull request has a merge commit that is not in main, or not known to be. " +
      '1 delivered pull request has checks that did not pass. 1 delivered pull request has checks without a final result. ' +
      `1 delivered pull request has no checks, or none that gave a verdict. 1 delivered pull request was checked only before merging. ${RECORD}`,
  ],
  [
    [pullRequest('agrees', 'delivered_checks_unavailable')], true,
    "Facts: 1 of 1 agrees with the repository's record. 1 delivered pull request has checks that are not known. " + RECORD,
  ],
  [
    [
      ...times(2, () => pullRequest('agrees', 'delivered_checked_before_merge')), ...times(2, () => pullRequest('agrees', 'delivered_unchecked')),
      ...times(2, () => pullRequest('agrees', 'delivered_checks_pending')), ...times(2, () => pullRequest('agrees', 'delivered_checks_failing')),
      pullRequest('agrees', 'merged_elsewhere'), pullRequest('agrees', 'merged_reach_unknown'),
    ], true,
    "Facts: 10 of 10 agree with the repository's record. 2 merged pull requests have merge commits that are not in main, or not known to be. " +
      '2 delivered pull requests have checks that did not pass. 2 delivered pull requests have checks without a final result. ' +
      `2 delivered pull requests have no checks, or none that gave a verdict. 2 delivered pull requests were checked only before merging. ${RECORD}`,
  ],
  [[retitled(pullRequest('agrees'))], true, `Facts: 1 of 1 agrees with the repository's record. 1 fact gives a pull request another title than the record does. ${RECORD}`],
  [
    [retitled(pullRequest('agrees')), retitled(pullRequest('differs'))], false,
    `Facts: not confirmed. 1 of 2 differs from the repository's record. 1 agrees with it. 2 facts give a pull request another title than the record does. ${RECORD}`,
  ],
];

for (const [facts, confirmed, line] of results) {
  test(`result: ${line.slice(0, 150)}`, () => {
    const check = checkOf(facts);
    assert.equal(resultLine(check), line);
    assert.equal(isConfirmed(check.counts), confirmed);
    assert.doesNotMatch(line, /passed/);
  });
}

test('the result says what stays open for a count that a record of chosen numbers cannot settle', () => {
  const count: ComparedFact = { ...other('git_commit'), source_kind: 'delivery_count', outcome: 'consistent' };
  const line = resultLine(checkOf([pullRequest('agrees'), count]));
  assert.ok(line.includes('1 is consistent with it (whether a count is complete is not in the record).'), line);
});

test('the result says when the record is not complete', () => {
  const line = resultLine(checkOf([pullRequest('agrees')], false));
  assert.ok(line.endsWith(`${RECORD} The record is not complete: the repository has more pull requests than it lists.`), line);
});

test("a fact's line gives its outcome and reason, and the record's sentence when it agrees and was merged", () => {
  const line = (fact: ComparedFact) => factLine({ ...fact, fact_id: 'f_one' });
  assert.equal(line(pullRequest('agrees')), 'f_one: agrees. The reason. Merged on 22 December.');
  assert.equal(line(pullRequest('agrees', 'in_progress', 'Still in progress.')), 'f_one: agrees. The reason.');
  assert.equal(line(pullRequest('differs')), 'f_one: differs. The reason.');
  assert.equal(line(other('document')), 'f_one: not compared. The reason.');
  assert.equal(line({ ...pullRequest('not_in_record'), pull_request: null }), 'f_one: not in the record. The reason.');
  assert.equal(line(pullRequest('agrees', 'merged_elsewhere', 'Merged into a\u001b[31m\u202e.')), 'f_one: agrees. The reason. Merged into a\\u001b[31m\\u202e.');
});

test("a fact's line shows both titles when they are not the same, escaped", () => {
  const line = factLine({ ...retitled(pullRequest('differs'), 'Fix\u200b', 'x\u001b[31m'), fact_id: 'f_one' });
  assert.equal(line, 'f_one: differs. The reason. The fact gives the title "Fix\\u200b", and the record gives "x\\u001b[31m".');
  // Cut at 300 characters, so a difference near the end of a fact's title still shows.
  assert.ok(factLine(retitled(pullRequest('agrees'), 'x'.repeat(300), 'y'.repeat(1_000))).endsWith(`"${'x'.repeat(300)}", and the record gives "${'y'.repeat(300)}…".`));
});

test('the way out names every cited pull request once, in order, and a folder that a shell reads as one word', () => {
  const cited = [126, 9, 113, 126].map((number, index) => ({ id: `f_${index}`, statement: 'x', source: { kind: 'pull_request' as const, number, state: 'open' as const, head_sha: 'a'.repeat(40) } }));
  const facts = [...cited, { id: 'f_x', statement: 'x', source: { kind: 'statement' as const, by: 'A. Person' } }];
  const { repository } = checkOf([]).evidence;
  const command = (folder: string) => collectHint(facts, [], repository, folder).split(': ')[1];
  assert.equal(command('jobs/week-1'), 'npm run cli -- collect github example-org/example-repo --out jobs/week-1 --pulls 9,113,126');
  const counted = { kind: 'delivery_count' as const, repository: 'example-org/example-repo', collected_at: '2026-12-24T07:12:00Z', states: ['dropped' as const], pull_requests: [9, 41] };
  assert.match(collectHint([...facts, { id: 'f_count', statement: 'x', source: counted }], [], repository, 'job'), / --pulls 9,41,113,126$/);
  assert.equal(command('~x'), "npm run cli -- collect github example-org/example-repo --out '~x' --pulls 9,113,126");
  assert.equal(command("my job's"), "npm run cli -- collect github example-org/example-repo --out 'my job'\\''s' --pulls 9,113,126");
});
