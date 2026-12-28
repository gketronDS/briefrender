// The record of a run and the marks people gave it, arranged by attempt.
import { createHash } from 'node:crypto';
import type { PersonReview } from '../person-review.ts';
import type { Attempt, RunRecord } from '../run-record.ts';

export type Outcome = PersonReview['marks'][number]['outcome'];

export interface PersonMark {
  outcome: Outcome;
  // False as soon as this reviewer marked the claim once while seeing the version or the other
  // marks: a later blind review cannot undo that.
  wasBlind: boolean;
}

export interface RunResults {
  record: RunRecord;
  // What people decided: by attempt (see attemptKey), then by reviewer, then by claim.
  peopleByAttempt: Map<string, Map<string, Map<string, PersonMark>>>;
}

export type RunCase = RunRecord['exam']['cases'][number];
export type TracedAttempt = Attempt & { trace_id: string };

const TRACE_ID = /^[0-9a-f]{32}$/;

export function hasTrace(attempt: Attempt): attempt is TracedAttempt {
  return attempt.status !== 'not_run' && attempt.trace_id !== null && TRACE_ID.test(attempt.trace_id);
}

export function attemptKey({ case_id, attempt }: { case_id: string; attempt: number }): string {
  return `${case_id} ${attempt}`;
}

export function runResults(record: RunRecord, reviews: readonly PersonReview[]): RunResults {
  const peopleByAttempt: RunResults['peopleByAttempt'] = new Map();
  // The oldest first, so that what a reviewer said last about a claim is what stays.
  const inOrder = reviews.toSorted((first, second) => Date.parse(first.reviewed_at) - Date.parse(second.reviewed_at));
  for (const { reviewer, was_blind, marks } of inOrder) {
    for (const mark of marks) {
      const byReviewer = peopleByAttempt.get(attemptKey(mark)) ?? new Map<string, Map<string, PersonMark>>();
      const byClaim = byReviewer.get(reviewer) ?? new Map<string, PersonMark>();
      const wasBlindBefore = byClaim.get(mark.claim_id)?.wasBlind ?? true;
      byClaim.set(mark.claim_id, { outcome: mark.outcome, wasBlind: wasBlindBefore && was_blind });
      byReviewer.set(reviewer, byClaim);
      peopleByAttempt.set(attemptKey(mark), byReviewer);
    }
  }
  return { record, peopleByAttempt };
}

// The sentence that names two attempts with one trace, or null. Langfuse would mix their scores.
export function sharedTraceProblem({ attempts }: RunRecord): string | null {
  const firstByTrace = new Map<string, Attempt>();
  for (const attempt of attempts.filter(hasTrace)) {
    const first = firstByTrace.get(attempt.trace_id);
    if (first !== undefined) {
      return `${attemptName(first)} and ${attemptName(attempt)} name the same trace, so their scores would be mixed.`;
    }
    firstByTrace.set(attempt.trace_id, attempt);
  }
  return null;
}

export function attemptName({ case_id, attempt }: Attempt): string {
  return `${case_id} attempt ${attempt}`;
}

// The same parts always give the same id, which is what makes sending twice harmless.
export function stableId(length: 16 | 32, ...parts: (string | number)[]): string {
  return createHash('sha256').update(JSON.stringify(['briefrender', ...parts])).digest('hex').slice(0, length);
}
