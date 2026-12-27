// Compares two run records: a verdict per dimension, and what is behind it.
import { differenceRange, findingOf } from './compare.ts';
import type { CasePair, DifferenceRange, Finding } from './compare.ts';
import { attemptResult, claimChanges, failuresByCapability } from './failure-analysis.ts';
import type { CapabilityFailures, ClaimChange } from './failure-analysis.ts';
import { groupedBy } from './grouped-by.ts';
import { DIMENSIONS } from './run-record.ts';
import type { Attempt, Dimension, RunRecord } from './run-record.ts';

export interface DimensionResult {
  dimension: Dimension;
  // `incomplete`: some attempts were not run or not decided. Leaving them out could tip the result.
  // `not_asked`: no case asks for anything in this dimension.
  finding: Finding | 'incomplete' | 'not_asked';
  range: DifferenceRange | null;
  // Families of cases: the pieces of evidence that the finding rests on.
  families: number;
  undecidedCases: string[];
}

export interface Crash {
  caseId: string;
  before: number;
  after: number;
  codes: string[];
}

export interface Spending {
  modelEstimatedUsd: number;
  // Null when any attempt's bill is unknown.
  modelPaidUsd: number | null;
  judgeEstimatedUsd: number;
  voiceAndRenderEstimatedUsd: number;
  secondsPerAttempt: number;
  retries: number;
}

export interface Comparison {
  isRehearsal: boolean;
  decides: Dimension;
  // The verdict on the question that was written down before the run.
  verdict: DimensionResult['finding'] | 'blocked';
  // Critical claims that never failed before and fail now. One failure is enough to block: it may
  // be luck, but for these claims a person should look before the version is used.
  blockedBy: ClaimChange[];
  dimensions: DimensionResult[];
  changes: ClaimChange[];
  crashes: Crash[];
  capabilities: CapabilityFailures[];
  spending: { before: Spending; after: Spending };
}

export type ComparisonOutcome = { status: 'compared'; comparison: Comparison } | { status: 'refused'; reasons: string[] };

export function compareRuns(baseline: RunRecord, candidate: RunRecord): ComparisonOutcome {
  const reasons = reasonsNotToCompare(baseline, candidate);
  if (reasons.length > 0) {
    return { status: 'refused', reasons };
  }
  const { decides, smallest_change_that_matters } = baseline.question;
  const dimensions = DIMENSIONS.map((dimension) => dimensionResult(baseline, candidate, dimension, smallest_change_that_matters));
  const changes = claimChanges(baseline, candidate);
  const blockedBy = changes.filter((change) => change.critical && change.before.notMet === 0 && change.after.notMet > 0);
  const decisive = dimensions.find((result) => result.dimension === decides);
  const comparison: Comparison = {
    isRehearsal: baseline.kind === 'rehearsal',
    decides,
    verdict: blockedBy.length > 0 ? 'blocked' : (decisive?.finding ?? 'not_asked'),
    blockedBy,
    dimensions,
    changes,
    crashes: crashes(baseline, candidate),
    capabilities: failuresByCapability(baseline, candidate),
    spending: { before: spendingOf(baseline.attempts), after: spendingOf(candidate.attempts) },
  };
  return { status: 'compared', comparison };
}

// Two runs can be compared only when nothing but the tested version differs.
function reasonsNotToCompare(baseline: RunRecord, candidate: RunRecord): string[] {
  const mustMatch: [what: string, read: (record: RunRecord) => unknown][] = [
    ['the kind of run (rehearsal or real)', (record) => record.kind],
    ['the question', (record) => record.question],
    ['the number of repeats', (record) => record.exam.repeats],
    ['the harness', (record) => record.exam.harness_commit],
    ['the cases', (record) => byKey(record.exam.cases, (item) => item.id)],
    ['the evaluators', (record) => byKey(record.exam.evaluators, (item) => item.name)],
  ];
  const reasons = mustMatch
    .filter(([, read]) => JSON.stringify(read(baseline)) !== JSON.stringify(read(candidate)))
    .map(([what]) => `${what} differs between the two runs`);
  if (baseline.run_id === candidate.run_id) {
    reasons.push('both are the same run');
  }
  return reasons;
}

function byKey<Item>(items: readonly Item[], keyOf: (item: Item) => string): Item[] {
  return items.toSorted((first, second) => (keyOf(first) < keyOf(second) ? -1 : 1));
}

function dimensionResult(baseline: RunRecord, candidate: RunRecord, dimension: Dimension, smallestChange: number): DimensionResult {
  const pairs: { family: string; before: number; after: number }[] = [];
  const undecidedCases: string[] = [];
  for (const { id, family } of baseline.exam.cases) {
    // Either run can show that the case asks for this: the other one may have crashed every time.
    if (dimension !== 'reliability' && !asksFor(baseline, id, dimension) && !asksFor(candidate, id, dimension)) {
      continue;
    }
    const before = shareOfGood(baseline, id, dimension);
    const after = shareOfGood(candidate, id, dimension);
    if (before === 'undecided' || after === 'undecided') {
      undecidedCases.push(id);
    } else {
      pairs.push({ family, before, after });
    }
  }
  const byFamily = [...groupedBy(pairs, (pair) => pair.family)].map(([family, members]): CasePair => {
    return { id: family, baseline: averageOf(members.map((pair) => pair.before)), candidate: averageOf(members.map((pair) => pair.after)) };
  });
  const range = byFamily.length === 0 ? null : differenceRange(byFamily);
  const result = { dimension, range, families: byFamily.length, undecidedCases };
  if (undecidedCases.length > 0) {
    return { ...result, finding: 'incomplete' };
  }
  return { ...result, finding: range === null ? 'not_asked' : findingOf(range, smallestChange) };
}

function asksFor(record: RunRecord, caseId: string, dimension: Dimension): boolean {
  return record.attempts.some((attempt) => attempt.case_id === caseId && attempt.marks.some((mark) => mark.dimension === dimension));
}

function shareOfGood(record: RunRecord, caseId: string, dimension: Dimension): number | 'undecided' {
  const results = record.attempts.filter((attempt) => attempt.case_id === caseId).map((attempt) => attemptResult(attempt, dimension));
  if (results.includes('undecided')) {
    return 'undecided';
  }
  return results.filter((result) => result === 'good').length / results.length;
}

function crashes(baseline: RunRecord, candidate: RunRecord): Crash[] {
  const crashed = (record: RunRecord, caseId: string) => record.attempts.filter((attempt) => attempt.case_id === caseId && attempt.status === 'crashed');
  return baseline.exam.cases.flatMap(({ id }) => {
    const before = crashed(baseline, id);
    const after = crashed(candidate, id);
    const codes = [...new Set([...before, ...after].map((attempt) => attempt.failure?.code ?? 'unknown'))];
    return codes.length === 0 ? [] : [{ caseId: id, before: before.length, after: after.length, codes }];
  });
}

function spendingOf(attempts: readonly Attempt[]): Spending {
  const total = (read: (attempt: Attempt) => number) => attempts.reduce((sum, attempt) => sum + read(attempt), 0);
  const billIsKnown = attempts.every((attempt) => attempt.costs.model_paid_usd !== null);
  return {
    modelEstimatedUsd: total((attempt) => attempt.costs.model_estimated_usd),
    modelPaidUsd: billIsKnown ? total((attempt) => attempt.costs.model_paid_usd ?? 0) : null,
    judgeEstimatedUsd: total((attempt) => attempt.costs.judge_estimated_usd),
    voiceAndRenderEstimatedUsd: total((attempt) => attempt.costs.voice_and_render_estimated_usd),
    secondsPerAttempt: total((attempt) => attempt.seconds) / attempts.length,
    retries: total((attempt) => attempt.retries),
  };
}

function averageOf(numbers: readonly number[]): number {
  return numbers.reduce((sum, number) => sum + number, 0) / numbers.length;
}
