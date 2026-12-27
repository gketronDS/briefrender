// What changed between two runs, claim by claim: how often each claim was met before and after,
// which step is to blame, and what the failure harms.
import { groupedBy } from './grouped-by.ts';
import { STEPS } from './run-record.ts';
import type { Attempt, Dimension, Mark, RunRecord, Step } from './run-record.ts';

export interface Tally {
  notMet: number;
  undecided: number;
  // Attempts in which the claim was marked. Attempts that crashed have no marks.
  marked: number;
}

export interface Blame {
  // The first step whose output shows the failure, or null when no step was recorded.
  step: Step | null;
  // False when an earlier step was not recorded, so the failure may have begun before `step`.
  isCertain: boolean;
}

export interface ClaimChange {
  caseId: string;
  claimId: string;
  dimension: Dimension;
  capability: string;
  critical: boolean;
  change: 'worse' | 'better';
  before: Tally;
  after: Tally;
  // One entry for each place where the failing attempts went wrong, most frequent first.
  // For a claim that got better, the attempts before the change.
  blamed: { blame: Blame; attempts: number }[];
  // The evaluator's reason in the first failing attempt.
  why: string | null;
}

export function claimChanges(baseline: RunRecord, candidate: RunRecord): ClaimChange[] {
  return baseline.exam.cases.flatMap(({ id: caseId }) => {
    const before = marksByClaim(baseline, caseId);
    const after = marksByClaim(candidate, caseId);
    return [...new Set([...before.keys(), ...after.keys()])].flatMap((claimId) => {
      const change = changeOf(caseId, before.get(claimId) ?? [], after.get(claimId) ?? []);
      return change === null ? [] : [change];
    });
  });
}

function marksByClaim(record: RunRecord, caseId: string): Map<string, Mark[]> {
  const marks = record.attempts.filter((attempt) => attempt.case_id === caseId).flatMap((attempt) => attempt.marks);
  return groupedBy(marks, (mark) => mark.id);
}

function changeOf(caseId: string, before: Mark[], after: Mark[]): ClaimChange | null {
  const example = after[0] ?? before[0];
  // When one version never got as far as a mark, there is nothing to compare: see `crashes`.
  if (example === undefined || before.length === 0 || after.length === 0) {
    return null;
  }
  const difference = shareNotMet(after) - shareNotMet(before);
  if (difference === 0) {
    return null;
  }
  const change = difference > 0 ? 'worse' : 'better';
  const failing = (change === 'worse' ? after : before).filter((mark) => mark.outcome === 'not_met');
  const { id: claimId, dimension, capability, critical } = example;
  return { caseId, claimId, dimension, capability, critical, change, before: tally(before), after: tally(after), blamed: blamed(failing), why: failing[0]?.why ?? null };
}

function shareNotMet(marks: Mark[]): number {
  return marks.filter((mark) => mark.outcome === 'not_met').length / marks.length;
}

function tally(marks: Mark[]): Tally {
  const count = (outcome: Mark['outcome']) => marks.filter((mark) => mark.outcome === outcome).length;
  return { notMet: count('not_met'), undecided: count('undecided'), marked: marks.length };
}

function blamed(failing: Mark[]): ClaimChange['blamed'] {
  const groups = groupedBy(failing.map(blameFor), (blame) => `${blame.step} ${blame.isCertain}`);
  const counted = [...groups.values()].map((blames) => ({ blame: blames[0] as Blame, attempts: blames.length }));
  return counted.sort((first, second) => second.attempts - first.attempts);
}

// A wanted claim is lost at the first step after which it never comes back; an unwanted one comes
// in at the first step after which it stays. A later step can repair an earlier one, so we walk
// back from the end for as long as the output is wrong.
export function blameFor(mark: Mark): Blame {
  const isWrong = (step: Step) => mark.found[step] !== undefined && mark.found[step] !== (mark.wanted === 'present');
  const recorded = STEPS.filter((step) => mark.found[step] !== undefined);
  let first: Step | null = null;
  for (const step of recorded.toReversed()) {
    if (!isWrong(step)) {
      break;
    }
    first = step;
  }
  if (first === null) {
    return { step: null, isCertain: false };
  }
  const stepBefore = STEPS[STEPS.indexOf(first) - 1];
  return { step: first, isCertain: stepBefore === undefined || mark.found[stepBefore] !== undefined };
}

// ── Marks of a whole attempt ─────────────────────────────────────────────────

export type AttemptResult = 'good' | 'bad' | 'undecided';

// An attempt is good in a dimension when every claim of that dimension is met. No video is no good
// video, so a crash counts as bad in all of them.
export function attemptResult(attempt: Attempt, dimension: Dimension): AttemptResult {
  if (attempt.status === 'not_run') {
    return 'undecided';
  }
  if (attempt.status === 'crashed') {
    return 'bad';
  }
  const outcomes = attempt.marks.filter((mark) => mark.dimension === dimension).map((mark) => mark.outcome);
  if (outcomes.includes('not_met')) {
    return 'bad';
  }
  // An attempt that lacks the marks its case asks for was not judged. Reliability needs no mark:
  // finishing is itself what it asks for.
  const isJudged = outcomes.length > 0 || dimension === 'reliability';
  return isJudged && !outcomes.includes('undecided') ? 'good' : 'undecided';
}

export interface CapabilityFailures {
  capability: string;
  before: number;
  after: number;
}

// Failed marks per capability, those that grew most first.
export function failuresByCapability(baseline: RunRecord, candidate: RunRecord): CapabilityFailures[] {
  const failed = (record: RunRecord) => record.attempts.flatMap((attempt) => attempt.marks).filter((mark) => mark.outcome === 'not_met');
  const before = groupedBy(failed(baseline), (mark) => mark.capability);
  const after = groupedBy(failed(candidate), (mark) => mark.capability);
  const capabilities = [...new Set([...before.keys(), ...after.keys()])];
  const counted = capabilities.map((capability) => ({ capability, before: before.get(capability)?.length ?? 0, after: after.get(capability)?.length ?? 0 }));
  return counted.sort((first, second) => second.after - second.before - (first.after - first.before));
}

