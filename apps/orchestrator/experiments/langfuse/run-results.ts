// The record of a run and the marks people gave it, arranged by attempt.
import { createHash } from 'node:crypto';
import type { PersonReview } from '../person-review.ts';
import type { Attempt, RunRecord } from '../run-record.ts';

export type Outcome = PersonReview['marks'][number]['outcome'];

export interface RunResults {
  record: RunRecord;
  // What people decided: by attempt (see attemptKey), then by reviewer, then by claim.
  peopleByAttempt: Map<string, Map<string, Map<string, Outcome>>>;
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
  for (const { reviewer, marks } of inOrder) {
    for (const mark of marks) {
      const byReviewer = peopleByAttempt.get(attemptKey(mark)) ?? new Map<string, Map<string, Outcome>>();
      const byClaim = byReviewer.get(reviewer) ?? new Map<string, Outcome>();
      byClaim.set(mark.claim_id, mark.outcome);
      byReviewer.set(reviewer, byClaim);
      peopleByAttempt.set(attemptKey(mark), byReviewer);
    }
  }
  return { record, peopleByAttempt };
}

// The same parts always give the same id, which is what makes sending twice harmless.
export function stableId(length: 16 | 32, ...parts: (string | number)[]): string {
  return createHash('sha256').update(JSON.stringify(['briefrender', ...parts])).digest('hex').slice(0, length);
}
