// What a pull request's recorded state allows anyone to say about it. A pure function of the
// evidence: the pull request's own title or description never decides the answer.
import type { CheckOutcome, CommitChecks, PullRequestEvidence } from '../../../../packages/contracts/src/repository-evidence.ts';
import { isFailedOutcome } from './summarize-checks.ts';

export type DeliveryAssessment =
  | 'delivered_and_checked'
  // It reached the default branch, and a later commit there says that it undoes it.
  | 'delivered_then_reverted'
  // The checks passed on the pull request's own last commit; none settled the merged result.
  | 'delivered_checked_before_merge'
  | 'delivered_checks_failing'
  // Still running, or ended with a result this version does not know.
  | 'delivered_checks_pending'
  // GitHub no longer has one of the commits, so its checks could not be read.
  | 'delivered_checks_unavailable'
  | 'delivered_unchecked'
  // Merged into a branch that is not the default one, which does not contain the merge commit.
  | 'merged_elsewhere'
  | 'merged_reach_unknown'
  | 'in_progress'
  | 'dropped';

export interface Delivery {
  assessment: DeliveryAssessment;
  // One plain sentence a client could read. It can hold a branch name as GitHub gave it, so
  // escape it before printing it in a terminal.
  sentence: string;
}

// What the sentence needs to know about the repository.
export interface DeliveryContext {
  defaultBranch: string;
  // When the evidence was collected: a day in another year is written with its year.
  collectedAt: string;
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

// ' on 12 March', or ' on 12 March 2019' when the evidence is from another year. In UTC, so the same file reads the same on every machine. Empty without a
// time, which the contract does not allow for a merged or closed pull request.
function onDay(timestamp: string | null, collectedAt: string): string {
  if (timestamp === null) {
    return '';
  }
  const date = new Date(timestamp);
  const year = date.getUTCFullYear();
  const yearIfOther = year === new Date(collectedAt).getUTCFullYear() ? '' : ` ${year}`;
  return ` on ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}${yearIfOther}`;
}

const AT_MERGE = 'at the merged commit';
const BEFORE_MERGE = 'on the last commit before merging';

function countOf(count: number): string {
  return count === 1 ? '1 check' : `${count} checks`;
}

// Merged, but not known to be in the default branch, whatever the checks say. The sentence
// speaks of the merge commit only: after a squash or a rebase the content can be there anyway.
function assessMergedElsewhere(pullRequest: PullRequestEvidence, { defaultBranch, collectedAt }: DeliveryContext): Delivery {
  const merged = `Merged into ${pullRequest.base_branch}${onDay(pullRequest.merged_at, collectedAt)}`;
  if (pullRequest.reached_default_branch === null) {
    return { assessment: 'merged_reach_unknown', sentence: `${merged}; whether its merge commit is in ${defaultBranch} is not known.` };
  }
  return { assessment: 'merged_elsewhere', sentence: `${merged}; its merge commit is not in ${defaultBranch}.` };
}

interface CheckedCommit {
  checks: CommitChecks;
  where: typeof AT_MERGE | typeof BEFORE_MERGE;
}

// The commits whose checks count. A merge that made no commit of its own has the same checks
// recorded twice; they are looked at once.
function checkedCommits({ checks }: PullRequestEvidence): CheckedCommit[] {
  const { merge_commit: atMerge, head_commit: atHead } = checks;
  if (atMerge === null) {
    return [{ checks: atHead, where: BEFORE_MERGE }];
  }
  if (atMerge.commit === atHead.commit) {
    return [{ checks: atMerge, where: AT_MERGE }];
  }
  return [{ checks: atMerge, where: AT_MERGE }, { checks: atHead, where: BEFORE_MERGE }];
}

// '1 of its 2 checks <problem> at the merged commit', for each commit where it is so, or
// null when it is so at none.
function describeProblem(commits: CheckedCommit[], hasProblem: (outcome: CheckOutcome) => boolean, problem: string): string | null {
  const parts: string[] = [];
  for (const { checks, where } of commits) {
    const problemCount = checks.runs.filter((run) => hasProblem(run.outcome)).length;
    if (problemCount > 0) {
      const all = countOf(checks.runs.length);
      const which = checks.runs.length === 1 ? `its ${all}` : `${problemCount} of its ${all}`;
      parts.push(`${which} ${problem} ${where}`);
    }
  }
  return parts.length === 0 ? null : parts.join(' and ');
}

function describePassed(checks: CommitChecks, where: string): string {
  const all = countOf(checks.runs.length);
  const passedCount = checks.runs.filter((run) => run.outcome === 'success').length;
  return passedCount === checks.runs.length
    ? `its ${all} passed ${where}`
    : `${passedCount} of its ${all} passed ${where} and the rest were skipped or gave no verdict`;
}

// 'the merged commit', for each commit whose checks could not be read, or null when all were.
function describeUnavailable(commits: CheckedCommit[]): string | null {
  const unavailable = commits.filter(({ checks }) => checks.summary === 'unavailable');
  const names = unavailable.map(({ where }) => (where === AT_MERGE ? 'the merged commit' : 'the last commit before merging'));
  return names.length === 0 ? null : names.join(' or ');
}

// Why a pass before the merge says nothing certain about the merged result.
function describeNothingAtMerge(atMerge: CommitChecks | null): string {
  if (atMerge === null) {
    return 'GitHub names no merged commit to look at';
  }
  const nothingRan = atMerge.runs.every((run) => run.outcome === 'skipped');
  return nothingRan ? 'none ran on the merged result' : 'none gave a verdict on the merged result';
}

// For a change that reached the default branch. The order matters: a change that was undone is no
// longer there, whatever its checks said. Then a failure at either commit outweighs the rest, then an unfinished check, then checks that could not be read, and only
// then does a pass count.
function assessDelivered(pullRequest: PullRequestEvidence, { collectedAt }: DeliveryContext): Delivery {
  const { merge_commit: atMerge, head_commit: atHead } = pullRequest.checks;
  const merged = `Merged${onDay(pullRequest.merged_at, collectedAt)}`;
  const commits = checkedCommits(pullRequest);

  if (pullRequest.revert?.state === 'reverted') {
    return { assessment: 'delivered_then_reverted', sentence: `${merged}, then reverted${onDay(pullRequest.revert.committed_at, collectedAt)}.` };
  }
  const failed = describeProblem(commits, isFailedOutcome, 'did not pass');
  if (failed !== null) {
    return { assessment: 'delivered_checks_failing', sentence: `${merged}, but ${failed}.` };
  }
  // Neither is a pass, but they are not the same: one is still running, the other has ended.
  const unfinished = describeProblem(commits, (outcome) => outcome === 'pending', 'had no result yet');
  const unrecognised = describeProblem(commits, (outcome) => outcome === 'unknown', 'ended with a result that is not recognised');
  const unsettled = [unfinished, unrecognised].filter((part) => part !== null);
  if (unsettled.length > 0) {
    return { assessment: 'delivered_checks_pending', sentence: `${merged}, but ${unsettled.join(' and ')}.` };
  }
  const unavailable = describeUnavailable(commits);
  if (unavailable !== null) {
    const sentence = `${merged}, but GitHub no longer has ${unavailable}, so what its checks said is not known.`;
    return { assessment: 'delivered_checks_unavailable', sentence };
  }
  if (atMerge?.summary === 'passed') {
    return { assessment: 'delivered_and_checked', sentence: `${merged}; ${describePassed(atMerge, AT_MERGE)}.` };
  }
  if (atHead.summary === 'passed') {
    const sentence = `${merged}; ${describePassed(atHead, BEFORE_MERGE)}; ${describeNothingAtMerge(atMerge)}.`;
    return { assessment: 'delivered_checked_before_merge', sentence };
  }
  const nothingFound = commits.every(({ checks }) => checks.runs.length === 0);
  const found = nothingFound ? 'no checks were found for it' : 'no check gave a verdict on it';
  return { assessment: 'delivered_unchecked', sentence: `${merged}; ${found}.` };
}

export function assessDelivery(pullRequest: PullRequestEvidence, context: DeliveryContext): Delivery {
  if (pullRequest.state === 'open') {
    const asDraft = pullRequest.draft ? ' as a draft' : '';
    return { assessment: 'in_progress', sentence: `Still in progress${asDraft}; it has not been merged.` };
  }
  if (pullRequest.state === 'closed_unmerged') {
    return { assessment: 'dropped', sentence: `Closed${onDay(pullRequest.closed_at, context.collectedAt)} without being merged.` };
  }
  if (pullRequest.reached_default_branch !== true) {
    return assessMergedElsewhere(pullRequest, context);
  }
  return assessDelivered(pullRequest, context);
}
