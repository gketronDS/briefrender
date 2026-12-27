import assert from 'node:assert/strict';
import { appendFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { compareCommand } from './compare-command.ts';
import { compareRuns } from './compare-runs.ts';
import type { Comparison } from './compare-runs.ts';
import { reportLines } from './comparison-report.ts';
import { blameFor } from './failure-analysis.ts';
import { saveRunRecord } from './record-files.ts';
import { RunRecordSchema } from './run-record.ts';
import type { RunRecord } from './run-record.ts';
import { changeMarks, sampleMark, sampleRun } from './testing/sample-run.ts';

const LOST_IN_PLAN = { outcome: 'not_met', found: { read_source: true, pick_evidence: true, plan: false }, why: 'The format is not named.' } as const;

function compared(baseline: RunRecord, candidate: RunRecord): Comparison {
  const outcome = compareRuns(RunRecordSchema.parse(baseline), RunRecordSchema.parse(candidate));
  assert.ok(outcome.status === 'compared', JSON.stringify(outcome));
  return outcome.comparison;
}

function twoRuns(): [RunRecord, RunRecord] {
  return [sampleRun('baseline'), sampleRun('candidate')];
}

test('two equal runs are about the same, with nothing to report', () => {
  const comparison = compared(...twoRuns());
  assert.equal(comparison.verdict, 'about_the_same');
  assert.deepEqual([comparison.changes, comparison.crashes, comparison.capabilities], [[], [], []]);
  assert.match(reportLines(comparison)[0]!, /^REHEARSAL/);
});

test('a claim that is lost in every case makes the candidate worse, with the step, the count and the harm', () => {
  const [baseline, candidate] = twoRuns();
  for (const { id } of candidate.exam.cases) {
    changeMarks(candidate, id, [1, 2, 3], LOST_IN_PLAN);
  }
  changeMarks(baseline, 'case-2', [3], LOST_IN_PLAN);
  const comparison = compared(baseline, candidate);
  assert.equal(comparison.verdict, 'worse');
  assert.deepEqual(comparison.changes[1], {
    caseId: 'case-2',
    claimId: 'json_default',
    dimension: 'factual_accuracy',
    capability: 'version_awareness',
    critical: false,
    change: 'worse',
    before: { notMet: 1, undecided: 0, marked: 3 },
    after: { notMet: 3, undecided: 0, marked: 3 },
    blamed: [{ blame: { step: 'plan', isCertain: true }, attempts: 3 }],
    why: 'The format is not named.',
  });
  assert.deepEqual(comparison.capabilities, [{ capability: 'version_awareness', before: 1, after: 24 }]);
  assert.match(reportLines(comparison).join('\n'), /case-2, json_default, affects factual accuracy\n {4}failed 1 of 3 times before and 3 of 3 times after\n {4}where: plan \(3\)\n {4}why: The format/);
});

test('one new failure of a critical claim blocks, however good the rest is', () => {
  const [baseline, candidate] = twoRuns();
  for (const { id } of baseline.exam.cases) {
    changeMarks(baseline, id, [1, 2, 3], LOST_IN_PLAN);
  }
  changeMarks(baseline, 'case-1', [1, 2, 3], { critical: true });
  assert.equal(compared(baseline, candidate).verdict, 'better');
  changeMarks(candidate, 'case-1', [1], { ...LOST_IN_PLAN, critical: true });
  const comparison = compared(baseline, candidate);
  assert.equal(comparison.verdict, 'blocked');
  assert.deepEqual(comparison.blockedBy.map((change) => change.caseId), ['case-1']);
});

test('a critical claim that failed before already is reported, and does not block', () => {
  const [baseline, candidate] = twoRuns();
  changeMarks(baseline, 'case-1', [1], { ...LOST_IN_PLAN, critical: true });
  changeMarks(candidate, 'case-1', [1, 2], { ...LOST_IN_PLAN, critical: true });
  const comparison = compared(baseline, candidate);
  assert.deepEqual(comparison.blockedBy, []);
  assert.equal(comparison.changes.length, 1);
});

test('one undecided mark leaves the verdict open instead of dropping the case', () => {
  const [baseline, candidate] = twoRuns();
  changeMarks(candidate, 'case-4', [2], { outcome: 'undecided' });
  const comparison = compared(baseline, candidate);
  assert.equal(comparison.verdict, 'incomplete');
  assert.deepEqual(comparison.dimensions[0]?.undecidedCases, ['case-4']);
});

test('a crash counts against the version, and an attempt that the exam did not run counts for nobody', () => {
  const [baseline, candidate] = twoRuns();
  const failure = { step: 'plan', code: 'timeout', message: 'No reply.' } as const;
  for (const attempt of candidate.attempts) {
    Object.assign(attempt, { status: 'crashed', failure, marks: [] });
  }
  const comparison = compared(baseline, candidate);
  assert.equal(comparison.verdict, 'worse');
  assert.equal(comparison.dimensions.find((result) => result.dimension === 'reliability')?.finding, 'worse');
  assert.equal(comparison.dimensions.find((result) => result.dimension === 'visual_quality')?.finding, 'not_asked');
  assert.deepEqual(comparison.crashes[0], { caseId: 'case-1', before: 0, after: 3, codes: ['timeout'] });

  candidate.attempts[0]!.status = 'not_run';
  assert.equal(compared(baseline, candidate).verdict, 'incomplete');
});

test('cases of one family count as one', () => {
  const [baseline, candidate] = twoRuns();
  for (const record of [baseline, candidate]) {
    record.exam.cases.forEach((item) => (item.family = 'one-source'));
  }
  const accuracy = compared(baseline, candidate).dimensions[0];
  assert.deepEqual([accuracy?.families, accuracy?.finding], [1, 'not_enough_evidence']);
});

test('the step to blame is the first after which the output stays wrong', () => {
  const blame = (found: object, wanted: 'present' | 'absent' = 'present') => blameFor(sampleMark({ found, wanted, outcome: 'not_met' }));
  assert.deepEqual(blame({ read_source: true, pick_evidence: false, plan: false }), { step: 'pick_evidence', isCertain: true });
  // Lost, repaired by the plan, and lost again when the video was made.
  assert.deepEqual(blame({ pick_evidence: false, plan: true, check_facts: true, render: false }), { step: 'render', isCertain: true });
  assert.deepEqual(blame({ read_source: false, pick_evidence: true, plan: true }, 'absent'), { step: 'pick_evidence', isCertain: true });
  // The step before was not recorded, so it may have begun there.
  assert.deepEqual(blame({ read_source: true, plan: false }), { step: 'plan', isCertain: false });
  assert.deepEqual(blame({}), { step: null, isCertain: false });
});

test('runs that differ in anything but the version are not compared', () => {
  const differences: [RegExp, (record: RunRecord) => void][] = [
    [/the cases/, (record) => (record.exam.cases[0]!.sha256 = 'f'.repeat(64))],
    [/the evaluators/, (record) => (record.exam.evaluators[0]!.version = '2')],
    [/the harness/, (record) => (record.exam.harness_commit = 'f'.repeat(40))],
    [/the question/, (record) => (record.question.decides = 'reliability')],
    [/the kind of run/, (record) => (record.kind = 'real')],
  ];
  for (const [expected, change] of differences) {
    const [baseline, candidate] = twoRuns();
    change(candidate);
    const outcome = compareRuns(baseline, candidate);
    assert.ok(outcome.status === 'refused' && outcome.reasons.length === 1 && expected.test(outcome.reasons[0]!), JSON.stringify(outcome));
  }
});

test('kinds of cost stay apart, and one unknown bill makes the total unknown', () => {
  const [baseline, candidate] = twoRuns();
  candidate.attempts[0]!.costs = { model_estimated_usd: 0.05, model_paid_usd: null, judge_estimated_usd: 0.2, voice_and_render_estimated_usd: 0 };
  const { before, after } = compared(baseline, candidate).spending;
  assert.equal(before.modelPaidUsd, 0);
  assert.equal(after.modelPaidUsd, null);
  assert.equal(after.judgeEstimatedUsd, 0.2);
  assert.ok(Math.abs(after.modelEstimatedUsd - 0.28) < 1e-9);
});

test('a record that leaves something out is refused', () => {
  const broken: [RegExp, (record: RunRecord) => void][] = [
    [/case-1 attempt 1 is missing/, (record) => void record.attempts.shift()],
    [/there twice/, (record) => void record.attempts.push(record.attempts[0]!)],
    [/without a single mark/, (record) => (record.attempts[0]!.marks = [])],
    [/must have one/, (record) => (record.attempts[0]!.status = 'crashed')],
    [/not one of the evaluators/, (record) => (record.attempts[0]!.marks[0]!.evaluator = 'somebody')],
    [/marks one claim twice/, (record) => void record.attempts[0]!.marks.push(sampleMark())],
  ];
  for (const [expected, change] of broken) {
    const record = sampleRun('baseline');
    change(record);
    const parsed = RunRecordSchema.safeParse(record);
    assert.ok(!parsed.success && parsed.error.issues.some((issue) => expected.test(issue.message)), String(expected));
  }
});

test('records are written once, read back by the command, and refused after a change', async () => {
  const results = await mkdtemp(join(tmpdir(), 'briefrender-runs-'));
  after(() => rm(results, { recursive: true, force: true }));
  const [baseline, candidate] = twoRuns();
  const folders = [await saveRunRecord(results, baseline), await saveRunRecord(results, candidate)];
  await assert.rejects(saveRunRecord(results, baseline), /EEXIST/);

  const output = await compareCommand(folders);
  assert.equal(output.exitCode, 0);
  assert.match(output.lines.join('\n'), /about the same/);
  assert.equal((await compareCommand([folders[0]!])).exitCode, 2);

  await appendFile(join(folders[1]!, 'record.json'), ' ');
  const refused = await compareCommand(folders);
  assert.equal(refused.exitCode, 1);
  assert.match(refused.lines.join(), /changed after it was written/);
});
