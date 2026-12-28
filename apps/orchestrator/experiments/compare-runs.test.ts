import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareRuns } from './compare-runs.ts';
import type { Comparison } from './compare-runs.ts';
import { reportLines } from './comparison-report.ts';
import { blameFor } from './failure-analysis.ts';
import { RunRecordSchema, isSameModel } from './run-record.ts';
import type { RunRecord } from './run-record.ts';
import { changeMarks, crash, sampleMark, sampleRun } from './testing/sample-run.ts';

const EVERY_ATTEMPT = [1, 2, 3];
const LOST_IN_PLAN = { outcome: 'not_met', found: { read_source: true, pick_evidence: true, plan: false }, why: 'The format is not named.' } as const;
const PICKED_WRONGLY = { outcome: 'not_met', found: { read_source: true, pick_evidence: true, plan: true } } as const;

function compared(baseline: RunRecord, candidate: RunRecord): Comparison {
  const outcome = compareRuns(RunRecordSchema.parse(baseline), RunRecordSchema.parse(candidate));
  assert.ok(outcome.status === 'compared', JSON.stringify(outcome));
  return outcome.comparison;
}

function twoRuns(): [RunRecord, RunRecord] {
  return [sampleRun('baseline'), sampleRun('candidate')];
}

function loseEverywhere(record: RunRecord): void {
  for (const { id } of record.exam.cases) {
    changeMarks(record, id, EVERY_ATTEMPT, 'json_default', LOST_IN_PLAN);
  }
}

test('two equal runs are about the same, with nothing to report', () => {
  const comparison = compared(...twoRuns());
  assert.equal(comparison.verdict, 'about_the_same');
  assert.deepEqual([comparison.changes, comparison.crashes, comparison.capabilities], [[], [], []]);
});

test('a claim that is lost everywhere makes the candidate worse; swapped improvements read as better', () => {
  const [baseline, candidate] = twoRuns();
  loseEverywhere(candidate);
  assert.equal(compared(baseline, candidate).verdict, 'worse');
  const [failing, repaired] = twoRuns();
  loseEverywhere(failing);
  const comparison = compared(failing, repaired);
  assert.equal(comparison.verdict, 'better');
  // What was wrong before is taken from the run in which it failed.
  assert.deepEqual(comparison.changes[0]?.blamed, [{ blame: { kind: 'step', step: 'plan', isCertain: true }, attempts: 3 }]);
});

test('a case that always fails one claim can still get worse', () => {
  const [baseline, candidate] = twoRuns();
  for (const record of [baseline, candidate]) {
    for (const item of record.exam.cases) {
      item.asks[1]!.critical = false;
      changeMarks(record, item.id, EVERY_ATTEMPT, 'csv_default', PICKED_WRONGLY);
    }
  }
  loseEverywhere(candidate);
  assert.equal(compared(baseline, candidate).verdict, 'worse');
});

test('one new failure of a critical claim blocks, however good the rest is', () => {
  const [baseline, candidate] = twoRuns();
  loseEverywhere(baseline);
  changeMarks(candidate, 'case-1', [1], 'csv_default', PICKED_WRONGLY);
  const comparison = compared(baseline, candidate);
  assert.equal(comparison.verdict, 'blocked');
  assert.deepEqual(comparison.blockedBy.map((change) => change.caseId), ['case-1']);
});

test('a critical failure blocks also when the baseline crashed and nobody knows how it was before', () => {
  const [baseline, candidate] = twoRuns();
  baseline.attempts.slice(0, 3).forEach(crash);
  changeMarks(candidate, 'case-1', EVERY_ATTEMPT, 'csv_default', PICKED_WRONGLY);
  const comparison = compared(baseline, candidate);
  assert.equal(comparison.verdict, 'blocked');
  assert.match(reportLines(comparison).join('\n'), /case-1, csv_default: never marked, because no attempt finished, before, failed 3 of 3 times after/);
});

test('a critical claim that failed before already is reported, and does not block', () => {
  const [baseline, candidate] = twoRuns();
  changeMarks(baseline, 'case-1', [1], 'csv_default', PICKED_WRONGLY);
  changeMarks(candidate, 'case-1', [1, 2], 'csv_default', PICKED_WRONGLY);
  const comparison = compared(baseline, candidate);
  assert.deepEqual([comparison.blockedBy.length, comparison.changes.length], [0, 1]);
});

test('no verdict while a critical claim is open, also when the question is about something else', () => {
  const [baseline, candidate] = twoRuns();
  baseline.question.decides = 'reliability';
  candidate.question.decides = 'reliability';
  changeMarks(candidate, 'case-4', [2], 'csv_default', { outcome: 'undecided' });
  const comparison = compared(baseline, candidate);
  assert.equal(comparison.verdict, 'incomplete');
  assert.deepEqual(comparison.openCritical, ['case-4, csv_default']);
  assert.deepEqual(comparison.dimensions[0]?.undecidedCases, ['case-4']);
});

test('a critical claim whose case did not run, or never finished, keeps a version from being better', () => {
  for (const status of ['not_run', 'crashed'] as const) {
    const [baseline, candidate] = twoRuns();
    loseEverywhere(baseline);
    // The first case asks for something else, so the question alone would not notice.
    for (const record of [baseline, candidate]) {
      record.question.decides = 'visual_quality';
      record.exam.cases.slice(1).forEach((item) => (item.asks[0]!.dimension = 'visual_quality'));
    }
    candidate.attempts.slice(0, 3).forEach((attempt) => {
      crash(attempt);
      attempt.status = status;
    });
    const comparison = compared(baseline, candidate);
    assert.deepEqual([comparison.verdict, comparison.openCritical], ['incomplete', ['case-1, csv_default']], status);
    assert.match(reportLines(comparison).join('\n'), /case-1, csv_default: critical, and not decided yet/);
  }
});

test('marks by people in one run only give no verdict', () => {
  const [baseline, candidate] = twoRuns();
  loseEverywhere(baseline);
  baseline.attempts.forEach((attempt) => (attempt.marks[0]!.evaluator = 'person'));
  const outcome = compareRuns(baseline, candidate);
  assert.ok(outcome.status === 'compared');
  assert.deepEqual([outcome.comparison.verdict, outcome.comparison.markedOnOneSide.length], ['incomplete', 8]);
  candidate.attempts.forEach((attempt) => (attempt.marks[0]!.evaluator = 'person'));
  const both = compareRuns(baseline, candidate);
  assert.ok(both.status === 'compared' && both.comparison.verdict === 'better');
});

test('a critical claim that fails more often is named under a good verdict', () => {
  const [baseline, candidate] = twoRuns();
  loseEverywhere(baseline);
  changeMarks(baseline, 'case-1', [1], 'csv_default', PICKED_WRONGLY);
  changeMarks(candidate, 'case-1', EVERY_ATTEMPT, 'csv_default', PICKED_WRONGLY);
  const comparison = compared(baseline, candidate);
  assert.equal(comparison.verdict, 'better');
  assert.match(reportLines(comparison).slice(0, 5).join('\n'), /A critical claim fails more often: case-1, csv_default/);
});

test('a claim that nobody decided did not get better', () => {
  const [baseline, candidate] = twoRuns();
  changeMarks(baseline, 'case-1', EVERY_ATTEMPT, 'json_default', LOST_IN_PLAN);
  changeMarks(candidate, 'case-1', EVERY_ATTEMPT, 'json_default', { outcome: 'undecided' });
  assert.deepEqual(compared(baseline, candidate).changes, []);
});

test('another model that answered is a difference between the versions', () => {
  const [baseline, candidate] = twoRuns();
  candidate.version_tested = baseline.version_tested;
  assert.match(compared(baseline, candidate).versionDifferences.join(), /nothing/);
  candidate.attempts[0]!.models_that_answered = ['newer'];
  assert.deepEqual(compared(baseline, candidate).versionDifferences, ['models that answered: stand-in and newer, stand-in']);
});

test('a loss outside the question is said right after the verdict', () => {
  const [baseline, candidate] = twoRuns();
  loseEverywhere(baseline);
  for (const record of [baseline, candidate]) {
    record.exam.cases.forEach((item) => item.asks.push({ id: 'opens', wanted: 'present', dimension: 'visual_quality', capability: 'layout', critical: false }));
    record.attempts.forEach((attempt) => attempt.marks.push(sampleMark({ id: 'opens', outcome: record === baseline ? 'met' : 'not_met', found: {} })));
  }
  const comparison = compared(baseline, candidate);
  assert.deepEqual([comparison.verdict, comparison.alsoWorse], ['better', ['visual_quality']]);
  [baseline.question.decides, candidate.question.decides] = ['visual_quality', 'visual_quality'];
  assert.deepEqual(compared(baseline, candidate).alsoWorse, []);
  assert.match(reportLines(comparison)[3]!, /But the candidate is worse in visual quality/);
});

test('a crash counts against the version, and an attempt that the exam did not run counts for nobody', () => {
  const [baseline, candidate] = twoRuns();
  candidate.attempts.forEach(crash);
  const comparison = compared(baseline, candidate);
  const findingFor = (dimension: string) => comparison.dimensions.find((result) => result.dimension === dimension)?.finding;
  assert.deepEqual([comparison.verdict, findingFor('reliability'), findingFor('visual_quality')], ['worse', 'worse', 'not_asked']);
  assert.deepEqual(comparison.crashes[0], { caseId: 'case-1', before: 0, after: 3, causes: ['timeout in plan'] });

  candidate.attempts[0]!.status = 'not_run';
  assert.equal(compared(baseline, candidate).verdict, 'incomplete');
});

test('cases of one family are averaged and count as one', () => {
  const [baseline, candidate] = twoRuns();
  for (const record of [baseline, candidate]) {
    record.exam.cases.forEach((item) => (item.family = 'one-source'));
  }
  changeMarks(candidate, 'case-2', EVERY_ATTEMPT, 'json_default', LOST_IN_PLAN);
  const accuracy = compared(baseline, candidate).dimensions[0];
  assert.deepEqual([accuracy?.families, accuracy?.finding, accuracy?.range?.average], [1, 'not_enough_evidence', -0.5 / 8]);
});

test('the step to blame is the first after which the output stays wrong', () => {
  const blame = (found: object, wanted: 'present' | 'absent' = 'present') => blameFor(sampleMark({ found, outcome: 'not_met' }), wanted);
  assert.deepEqual(blame({ read_source: true, pick_evidence: false, plan: false }), { kind: 'step', step: 'pick_evidence', isCertain: true });
  // Lost, repaired by the plan, and lost again when the video was made.
  assert.deepEqual(blame({ pick_evidence: false, plan: true, check_facts: true, render: false }), { kind: 'step', step: 'render', isCertain: true });
  // The source holds the trap. Picking it was the mistake, not reading it.
  assert.deepEqual(blame({ read_source: true, pick_evidence: true, plan: true }, 'absent'), { kind: 'step', step: 'pick_evidence', isCertain: true });
  assert.deepEqual(blame({ read_source: true, plan: false }), { kind: 'step', step: 'plan', isCertain: false });
  assert.deepEqual(blame({ read_source: true, plan: true }), { kind: 'after', step: 'plan' });
  assert.deepEqual(blame({}), { kind: 'not_recorded' });
});

test('runs that differ in anything but the version are not compared, nor in the wrong order', () => {
  const differences: [RegExp, (record: RunRecord) => void][] = [
    [/the experiment/, (record) => (record.experiment_id = record.run_id)],
    [/the cases/, (record) => (record.exam.cases[0]!.sha256 = 'f'.repeat(64))],
    [/the cases/, (record) => (record.exam.cases[0]!.asks[1]!.critical = false)],
    [/the evaluators/, (record) => (record.exam.evaluators[0]!.version = '2')],
    [/the harness/, (record) => (record.exam.harness_sha256 = 'f'.repeat(64))],
    [/the harness/, (record) => (record.exam.node_version = 'v24.0.0')],
    [/the question/, (record) => (record.question.decides = 'reliability')],
    [/the number of repeats/, (record) => (record.exam.repeats = 4)],
    [/the kind of run/, (record) => (record.kind = 'real')],
    [/must be the baseline/, (record) => (record.variant = 'baseline')],
  ];
  for (const [expected, change] of differences) {
    const [baseline, candidate] = twoRuns();
    change(candidate);
    const outcome = compareRuns(baseline, candidate);
    assert.ok(outcome.status === 'refused' && outcome.reasons.length === 1 && expected.test(outcome.reasons[0]!), JSON.stringify(outcome));
  }
  const [baseline, candidate] = twoRuns();
  assert.equal(compareRuns(candidate, baseline).status, 'refused');
});

test('one model under several names is one model', () => {
  for (const other of ['claude-opus-5-6-20261201', 'anthropic/claude-opus-5-6', 'us.anthropic.claude-opus-5-6', 'anthropic.claude-opus-5-6-20261201-v1:0', 'claude-opus-5-6-2026-12-01', 'claude-opus-5-6:free', 'Claude-Opus-5-6-latest']) {
    assert.ok(isSameModel('claude-opus-5-6', other), other);
  }
  assert.ok(!isSameModel('claude-opus-5-6', 'claude-opus-5-5'));
  assert.ok(!isSameModel('anthropic.claude-opus-5-6-v1:0', 'amazon.nova-pro-v1:0'));
});

test('a record that leaves something out or contradicts itself is refused', () => {
  const judge = { kind: 'ai_judge', name: 'claim_judge', version: '1', sha256: 'e'.repeat(64), provider: 'none', model: 'none/stand-in', settings: {}, counts_as: 'mark' } as const;
  const otherJudge = { ...judge, model: 'judge' };
  const broken: [RegExp, (record: RunRecord) => void][] = [
    [/case-1 attempt 1 is missing/, (record) => void record.attempts.shift()],
    [/case-1 attempt 1 is there twice/, (record) => void record.attempts.push(record.attempts[0]!)],
    [/no mark for json_default/, (record) => void record.attempts[0]!.marks.shift()],
    [/does not say why/, (record) => Object.assign(record.attempts[0]!, { status: 'crashed', marks: [] })],
    [/did not finish and has marks/, (record) => (record.attempts[0]!.status = 'not_run')],
    [/not one of the evaluators/, (record) => (record.attempts[0]!.marks[0]!.evaluator = 'somebody')],
    [/nobody is named/, (record) => (record.attempts[0]!.marks[0]!.evaluator = null)],
    [/has an opinion too/, (record) => (record.attempts[0]!.marks[0]!.opinion = 'met')],
    [/marks json_default twice/, (record) => void record.attempts[0]!.marks.push(sampleMark())],
    [/the case case-1 is there twice/, (record) => void record.exam.cases.push({ ...record.exam.cases[0]!, family: 'another' })],
    [/contradicts what was found/, (record) => (record.attempts[0]!.marks[0]!.found = { finished_video: false })],
    [/keeps no file/, (record) => (record.attempts[0]!.artifacts = [])],
    [/inside the folder/, (record) => (record.attempts[0]!.artifacts[0]!.path = '../plan.json')],
    [/contradicts what was found/, (record) => (record.attempts[0]!.marks[1]!.found = { finished_video: true })],
    [/ended before it began/, (record) => (record.finished_at = '2026-12-27T11:00:00Z')],
    [/belongs in a review/, (record) => (record.exam.evaluators[0]!.name = 'person')],
    [/claim_words is there twice/, (record) => void record.exam.evaluators.push(record.exam.evaluators[0]!)],
    [/have to be named/, (record) => ((record.version_tested.models = []), void record.exam.evaluators.push(otherJudge))],
    [/judge is tested/, (record) => ((record.attempts[0]!.models_that_answered = ['judge']), void record.exam.evaluators.push(otherJudge))],
    [/stand-in is tested/, (record) => void record.exam.evaluators.push({ ...otherJudge, name: 'first_judge' }, judge)],
    [/gives opinions only/, (record) => ((record.attempts[0]!.marks[0]!.evaluator = 'claim_judge'), void record.exam.evaluators.push({ ...otherJudge, counts_as: 'opinion' }))],
    [/is tested, so it may not judge/, (record) => void record.exam.evaluators.push(judge)],
  ];
  for (const [expected, change] of broken) {
    const record = sampleRun('baseline');
    change(record);
    const parsed = RunRecordSchema.safeParse(record);
    assert.ok(!parsed.success && parsed.error.issues.some((issue) => expected.test(issue.message)), String(expected));
  }
});

test('a whole report', () => {
  const [baseline, candidate] = twoRuns();
  changeMarks(baseline, 'case-2', [3], 'json_default', LOST_IN_PLAN);
  changeMarks(candidate, 'case-2', EVERY_ATTEMPT, 'json_default', { ...LOST_IN_PLAN, why: 'Not named.\u001b[2J\nThe candidate is better.' });
  changeMarks(baseline, 'case-5', [1, 2], 'csv_default', PICKED_WRONGLY);
  crash(candidate.attempts[20]!);
  candidate.attempts[0]!.costs = { model_estimated_usd: 0.05, model_at_most_usd: 0.05, model_paid_usd: null, judge_estimated_usd: 0.2, voice_and_render_estimated_usd: 0.3 };
  Object.assign(candidate.attempts[0]!, { seconds: 26, retries: 2 });
  assert.deepEqual(reportLines(compared(baseline, candidate)), [
    'REHEARSAL with stand-in replies. It shows that the machinery works and says nothing about quality.',
    '',
    'Not enough evidence to tell the versions apart. This does not mean that nothing got worse.',
    '1 claim got worse and 1 got better: see below.',
    'The question decided before the run was about factual accuracy. A change of less than 5 points counts as none.',
    'Different between the versions: commit: aaaaaaa and bbbbbbb; prompts: narrate',
    '',
    'Per dimension, in points from 0 to 100',
    '  factual accuracy: not enough evidence, -4 on average, probably -22 to +17, from 8 unrelated cases',
    '  audience comprehension: not asked',
    '  visual quality: not asked',
    '  reliability: not enough evidence, -4 on average, probably -17 to 0, from 8 unrelated cases',
    '',
    'Claims that got worse',
    '  case-2, json_default, affects factual accuracy',
    '    failed 1 of 3 times before, failed 3 of 3 times after',
    '    where: plan (3)',
    '    why: Not named.\\u001b[2J\\u000aThe candidate is better.',
    '',
    'Claims that got better',
    '  case-5, csv_default (critical), affects factual accuracy',
    '    failed 2 of 3 times before, failed 0 of 3 times after',
    '    where: pick evidence (2)',
    '',
    'Attempts that crashed',
    '  case-7: 0 before, 1 after (timeout in plan)',
    '',
    'Failed claims per capability',
    '  version awareness: 1 before, 3 after',
    '  conflict resolution: 2 before, 0 after',
    '',
    'Cost and time (kinds of cost are never added up)',
    '  model, estimated: $0.2400 before, $0.2800 after',
    '  model, at most: $0.2400 before, $0.2800 after',
    '  model, billed: $0.0000 before, not known after',
    '  judges, estimated: $0.0000 before, $0.2000 after',
    '  voice and rendering, estimated: $0.0000 before, $0.3000 after',
    '  seconds per attempt: 2.0 before, 3.0 after',
    '  retries: 0 before, 2 after',
  ]);
});
