// Compares two run records: a verdict per dimension, and what is behind it.
import { differenceRange, findingOf } from './compare.ts';
import type { CasePair, DifferenceRange, Finding } from './compare.ts';
import { attemptScore, claimChanges, failuresByCapability, marksOf, tally } from './failure-analysis.ts';
import type { CapabilityFailures, ClaimChange } from './failure-analysis.ts';
import { groupedBy } from './grouped-by.ts';
import { DIMENSIONS } from './run-record.ts';
import type { Ask, Attempt, Dimension, RunRecord } from './run-record.ts';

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
  causes: string[];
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
  // Critical claims that fail now and have no failure on record from before. One is enough to block:
  // it may be luck, but for these claims a person should look before the version is used.
  blockedBy: ClaimChange[];
  // Critical claims of the candidate that nobody has decided yet. Until then there is no verdict.
  openCritical: string[];
  // Dimensions other than the decisive one in which the candidate lost.
  alsoWorse: Dimension[];
  // What differs between the versions, as far as the records say.
  versionDifferences: string[];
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
  const blockedBy = changes.filter(({ ask, before, after }) => ask.critical && before.notMet === 0 && after.notMet > 0);
  const openCritical = openCriticalClaims(candidate);
  const decisive = dimensions.find((result) => result.dimension === decides)?.finding ?? 'not_asked';
  const verdictWithoutBlock = openCritical.length > 0 ? 'incomplete' : decisive;
  const comparison: Comparison = {
    isRehearsal: baseline.kind === 'rehearsal',
    decides,
    verdict: blockedBy.length > 0 ? 'blocked' : verdictWithoutBlock,
    blockedBy,
    openCritical,
    alsoWorse: dimensions.filter((result) => result.dimension !== decides && result.finding === 'worse').map((result) => result.dimension),
    versionDifferences: versionDifferences(baseline, candidate),
    dimensions,
    changes,
    crashes: crashes(baseline, candidate),
    capabilities: failuresByCapability(baseline, candidate),
    spending: { before: spendingOf(baseline.attempts), after: spendingOf(candidate.attempts) },
  };
  return { status: 'compared', comparison };
}

function openCriticalClaims(record: RunRecord): string[] {
  return record.exam.cases.flatMap(({ id, asks }) =>
    asks.filter((ask) => ask.critical && tally(marksOf(record, id, ask.id)).undecided > 0).map((ask) => `${id}, ${ask.id}`),
  );
}

function versionDifferences(baseline: RunRecord, candidate: RunRecord): string[] {
  const { version_tested: before } = baseline;
  const { version_tested: after } = candidate;
  const differs = (first: unknown, second: unknown) => JSON.stringify(first) !== JSON.stringify(second);
  const listed = <Item>(what: string, first: Item[], second: Item[], keyOf: (item: Item) => string) => {
    const keys = [...new Set([...first, ...second].map(keyOf))];
    const changed = keys.filter((key) => differs(first.filter((item) => keyOf(item) === key), second.filter((item) => keyOf(item) === key)));
    return changed.length === 0 ? [] : [`${what}: ${changed.join(', ')}`];
  };
  const differences = [
    ...(before.commit === after.commit ? [] : [`commit: ${before.commit.slice(0, 7)} and ${after.commit.slice(0, 7)}`]),
    ...(differs(before.uncommitted_changes, after.uncommitted_changes) ? ['changes that were not committed'] : []),
    ...listed('prompts', before.prompts, after.prompts, (prompt) => prompt.name),
    ...listed('models', before.models, after.models, (model) => model.step),
    ...listed('components', before.components, after.components, (component) => component.name),
  ];
  return differences.length === 0 ? ['nothing: both runs tested the same version'] : differences;
}

// Two runs can be compared only when nothing but the tested version differs.
function reasonsNotToCompare(baseline: RunRecord, candidate: RunRecord): string[] {
  if (baseline.variant !== 'baseline' || candidate.variant !== 'candidate') {
    return [`the first run must be the baseline and the second the candidate; these are ${baseline.variant} and ${candidate.variant}`];
  }
  const mustMatch: [what: string, read: (record: RunRecord) => unknown][] = [
    ['the experiment', (record) => record.experiment_id],
    ['the kind of run (rehearsal or real)', (record) => record.kind],
    ['the question', (record) => record.question],
    ['the number of repeats', (record) => record.exam.repeats],
    ['the harness', (record) => [record.exam.harness_commit, record.exam.node_version]],
    ['the cases', (record) => byKey(record.exam.cases, (item) => item.id)],
    ['the evaluators', (record) => byKey(record.exam.evaluators, (item) => item.name)],
  ];
  return mustMatch
    .filter(([, read]) => JSON.stringify(read(baseline)) !== JSON.stringify(read(candidate)))
    .map(([what]) => `${what} differs between the two runs`);
}

function byKey<Item>(items: readonly Item[], keyOf: (item: Item) => string): Item[] {
  return items.toSorted((first, second) => (keyOf(first) < keyOf(second) ? -1 : 1));
}

function dimensionResult(baseline: RunRecord, candidate: RunRecord, dimension: Dimension, smallestChange: number): DimensionResult {
  const pairs: { family: string; before: number; after: number }[] = [];
  const undecidedCases: string[] = [];
  for (const { id, family, asks } of baseline.exam.cases) {
    // Every case asks that Briefrender finishes.
    if (dimension !== 'reliability' && !asks.some((ask) => ask.dimension === dimension)) {
      continue;
    }
    const before = averageScore(baseline, id, asks, dimension);
    const after = averageScore(candidate, id, asks, dimension);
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

function averageScore(record: RunRecord, caseId: string, asks: readonly Ask[], dimension: Dimension): number | 'undecided' {
  const scores = record.attempts.filter((attempt) => attempt.case_id === caseId).map((attempt) => attemptScore(attempt, asks, dimension));
  const decided = scores.filter((score) => score !== 'undecided');
  return decided.length < scores.length ? 'undecided' : averageOf(decided);
}

function crashes(baseline: RunRecord, candidate: RunRecord): Crash[] {
  const crashed = (record: RunRecord, caseId: string) => record.attempts.filter((attempt) => attempt.case_id === caseId && attempt.status === 'crashed');
  return baseline.exam.cases.flatMap(({ id }) => {
    const before = crashed(baseline, id);
    const after = crashed(candidate, id);
    const causes = [...new Set([...before, ...after].map(({ failure }) => `${failure?.code ?? 'unknown'} in ${failure?.step ?? 'an unknown step'}`))];
    return causes.length === 0 ? [] : [{ caseId: id, before: before.length, after: after.length, causes }];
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
