// What a pull request's recorded state allows anyone to say about it. A pure function of the
// evidence: the pull request's own title or description never decides the answer.
import type { Checks, PullRequestEvidence } from '../../../../packages/contracts/src/repository-evidence.ts';
import { isFailedOutcome, isUnsettledOutcome } from './summarize-checks.ts';

export type DeliveryAssessment =
  | 'delivered_and_checked'
  | 'delivered_checks_failing'
  | 'delivered_checks_pending'
  | 'delivered_unchecked'
  | 'in_progress'
  | 'dropped';

export interface Delivery {
  assessment: DeliveryAssessment;
  // One plain sentence a client could read.
  sentence: string;
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

// ' on 12 March', in UTC so the same file reads the same on every machine. Empty without a
// time, which the contract does not allow for a merged or closed pull request.
function onDay(timestamp: string | null): string {
  if (timestamp === null) {
    return '';
  }
  const date = new Date(timestamp);
  return ` on ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
}

// Checks read before the merge do not prove the merged result, so the sentence says which.
function whereChecked(checks: Checks): string {
  return checks.commit_kind === 'merge_commit'
    ? 'at the merged commit'
    : 'on the last commit before the merge, not at the merged commit';
}

function countOf(count: number): string {
  return count === 1 ? '1 check' : `${count} checks`;
}

function assessMerged(pullRequest: PullRequestEvidence): Delivery {
  const checks = pullRequest.checks;
  const merged = `Merged${onDay(pullRequest.merged_at)}`;
  const where = whereChecked(checks);
  const all = countOf(checks.runs.length);

  if (checks.summary === 'failed') {
    const failedCount = checks.runs.filter((run) => isFailedOutcome(run.outcome)).length;
    return { assessment: 'delivered_checks_failing', sentence: `${merged}, but ${failedCount} of its ${all} did not pass ${where}.` };
  }
  if (checks.summary === 'pending') {
    const unsettledCount = checks.runs.filter((run) => isUnsettledOutcome(run.outcome)).length;
    return { assessment: 'delivered_checks_pending', sentence: `${merged}, but ${unsettledCount} of its ${all} had no result yet ${where}.` };
  }
  if (checks.summary === 'none') {
    const found = checks.runs.length === 0 ? 'no checks were found for it' : 'no check gave a verdict on it';
    return { assessment: 'delivered_unchecked', sentence: `${merged}; ${found}.` };
  }

  const passedCount = checks.runs.filter((run) => run.outcome === 'success').length;
  const passed =
    passedCount === checks.runs.length
      ? `its ${all} passed ${where}`
      : `${passedCount} of its ${all} passed ${where} and the rest were skipped or gave no verdict`;
  return { assessment: 'delivered_and_checked', sentence: `${merged}; ${passed}.` };
}

export function assessDelivery(pullRequest: PullRequestEvidence): Delivery {
  if (pullRequest.state === 'open') {
    const asDraft = pullRequest.draft ? ' as a draft' : '';
    return { assessment: 'in_progress', sentence: `Still in progress${asDraft}; it has not been merged.` };
  }
  if (pullRequest.state === 'closed_unmerged') {
    return { assessment: 'dropped', sentence: `Closed${onDay(pullRequest.closed_at)} without being merged.` };
  }
  return assessMerged(pullRequest);
}
