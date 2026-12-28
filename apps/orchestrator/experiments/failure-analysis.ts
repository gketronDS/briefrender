// What changed between two runs, claim by claim: how often each claim was met before and after,
// which step is to blame, and what the failure harms.
import { groupedBy } from './grouped-by.ts';
import { STEPS } from './run-record.ts';
import type { Ask, Attempt, Dimension, Mark, RunRecord, Step } from './run-record.ts';

export interface Tally {
  notMet: number;
  undecided: number;
  // Attempts in which the claim was marked. Attempts that did not finish have no marks.
  marked: number;
}

export type Blame =
  // The first step whose output shows the failure. `isCertain` is false when the step before it was
  // not recorded, so the failure may have begun there.
  | { kind: 'step'; step: Step; isCertain: boolean }
  // Every recorded step was right, so it went wrong after the last of them.
  | { kind: 'after'; step: Step }
  | { kind: 'not_recorded' };

export interface ClaimChange {
  caseId: string;
  ask: Ask;
  change: 'worse' | 'better';
  before: Tally;
  after: Tally;
  // Where the failing attempts went wrong, most frequent first. For a claim that got better, these
  // are the attempts before the change.
  blamed: { blame: Blame; attempts: number }[];
  // The evaluator's reason in the first failing attempt.
  why: string | null;
}

export function claimChanges(baseline: RunRecord, candidate: RunRecord): ClaimChange[] {
  return baseline.exam.cases.flatMap(({ id: caseId, asks }) =>
    asks.flatMap((ask) => {
      const change = changeOf(caseId, ask, marksOf(baseline, caseId, ask.id), marksOf(candidate, caseId, ask.id));
      return change === null ? [] : [change];
    }),
  );
}

export function marksOf(record: RunRecord, caseId: string, askId: string): Mark[] {
  const attempts = record.attempts.filter((attempt) => attempt.case_id === caseId);
  return attempts.flatMap((attempt) => attempt.marks).filter((mark) => mark.id === askId);
}

function changeOf(caseId: string, ask: Ask, before: Mark[], after: Mark[]): ClaimChange | null {
  // No attempt of the candidate finished: that is reported as a crash and not as a better claim.
  if (after.length === 0) {
    return null;
  }
  // When no attempt of the baseline finished, every failure now is news.
  const difference = shareNotMet(after) - shareNotMet(before);
  if (difference === 0) {
    return null;
  }
  // While attempts of the candidate are open, fewer known failures do not mean a better claim.
  if (difference < 0 && tally(after).undecided > 0) {
    return null;
  }
  const change = difference > 0 ? 'worse' : 'better';
  const failing = (change === 'worse' ? after : before).filter((mark) => mark.outcome === 'not_met');
  return { caseId, ask, change, before: tally(before), after: tally(after), blamed: blamed(failing, ask), why: failing[0]?.why ?? null };
}

function shareNotMet(marks: Mark[]): number {
  return marks.length === 0 ? 0 : tally(marks).notMet / marks.length;
}

export function tally(marks: Mark[]): Tally {
  const count = (outcome: Mark['outcome']) => marks.filter((mark) => mark.outcome === outcome).length;
  return { notMet: count('not_met'), undecided: count('undecided'), marked: marks.length };
}

function blamed(failing: Mark[], ask: Ask): ClaimChange['blamed'] {
  const groups = groupedBy(failing.map((mark) => blameFor(mark, ask.wanted)), (blame) => JSON.stringify(blame));
  const counted = [...groups.values()].map((blames) => ({ blame: blames[0] as Blame, attempts: blames.length }));
  return counted.toSorted((first, second) => second.attempts - first.attempts);
}

// A wanted claim is lost at the first step after which it never comes back; an unwanted one comes
// in at the first step after which it stays. A later step can repair an earlier one, so we walk
// back from the end for as long as the output is wrong.
export function blameFor(mark: Mark, wanted: Ask['wanted']): Blame {
  // A source may hold the false claim on purpose, as an outdated README does. Reading it is no
  // mistake; picking it as evidence is.
  const steps: Step[] = wanted === 'absent' ? STEPS.filter((step) => step !== 'read_source') : [...STEPS];
  const recorded = steps.filter((step) => mark.found[step] !== undefined);
  const last = recorded.at(-1);
  if (last === undefined) {
    return { kind: 'not_recorded' };
  }
  const lastRight = recorded.findLastIndex((step) => mark.found[step] === (wanted === 'present'));
  const first = recorded[lastRight + 1];
  if (first === undefined) {
    return { kind: 'after', step: last };
  }
  const stepBefore = steps[steps.indexOf(first) - 1];
  return { kind: 'step', step: first, isCertain: stepBefore === undefined || mark.found[stepBefore] !== undefined };
}

// ── Marks of a whole attempt ─────────────────────────────────────────────────

// The share of what the case asks in this dimension that the attempt met. All or nothing would
// hide a fall from nine good claims to none in a case where the tenth always fails.
// No video is no good video, so a crash scores 0.
export function attemptScore(attempt: Attempt, asks: readonly Ask[], dimension: Dimension): number | 'undecided' {
  if (attempt.status === 'not_run') {
    return 'undecided';
  }
  if (attempt.status === 'crashed') {
    return 0;
  }
  const askedIds = asks.filter((ask) => ask.dimension === dimension).map((ask) => ask.id);
  const marks = attempt.marks.filter((mark) => askedIds.includes(mark.id));
  if (marks.some((mark) => mark.outcome === 'undecided')) {
    return 'undecided';
  }
  // Finishing is itself what reliability asks for, also when the case lists nothing else.
  const met = marks.filter((mark) => mark.outcome === 'met').length;
  return marks.length === 0 ? 1 : met / marks.length;
}

export interface CapabilityFailures {
  capability: string;
  before: number;
  after: number;
}

// Failed marks per capability, those that grew most first.
export function failuresByCapability(baseline: RunRecord, candidate: RunRecord): CapabilityFailures[] {
  const before = failedCapabilities(baseline);
  const after = failedCapabilities(candidate);
  const count = (items: string[], capability: string) => items.filter((item) => item === capability).length;
  const counted = [...new Set([...before, ...after])].map((capability) => ({ capability, before: count(before, capability), after: count(after, capability) }));
  return counted.toSorted((first, second) => second.after - second.before - (first.after - first.before));
}

function failedCapabilities(record: RunRecord): string[] {
  return record.exam.cases.flatMap(({ id, asks }) => asks.flatMap((ask) => marksOf(record, id, ask.id).filter((mark) => mark.outcome === 'not_met').map(() => ask.capability)));
}
