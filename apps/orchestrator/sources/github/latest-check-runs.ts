// Keeps only the latest run of each check at one commit.
//
// GitHub lists the latest run of a check inside each "check suite". A second run of the same
// workflow is often a suite of its own, so a check that failed and later passed is listed
// twice. Two different checks can also share a name, and those must both stay.
import { z } from 'zod';
import { BoundedTextSchema, CountSchema } from '../../../../packages/contracts/src/repository-evidence.ts';
import type { CheckOutcome, CheckRun } from '../../../../packages/contracts/src/repository-evidence.ts';
import type { GitHubClient } from './github-client.ts';
import { commitNotFound, isAboutOneQuestion } from './github-errors.ts';
import { parseReply } from './parse-reply.ts';

export interface ListedCheckRun {
  // GitHub numbers check runs in the order it creates them.
  id: number;
  // Null when GitHub names no app or no suite.
  app: { id: number; isGitHubActions: boolean } | null;
  suiteId: number | null;
  run: CheckRun;
}

// Which workflow, started by which event on which branch, each suite of GitHub Actions belongs to.
type WorkflowBySuite = ReadonlyMap<number, string>;

const WorkflowRunSchema = z.object({
  check_suite_id: CountSchema,
  workflow_id: CountSchema,
  event: BoundedTextSchema,
  // For a tag, its name.
  head_branch: BoundedTextSchema.nullish(),
});
const WorkflowRunsSchema = z.object({ workflow_runs: z.array(WorkflowRunSchema).max(100) });

// The runs grouped by `keyOf`, in the order they are listed.
function groupRuns(runs: ListedCheckRun[], keyOf: (listed: ListedCheckRun) => string): ListedCheckRun[][] {
  const groups = new Map<string, ListedCheckRun[]>();
  for (const listed of runs) {
    const key = keyOf(listed);
    groups.set(key, [...(groups.get(key) ?? []), listed]);
  }
  return [...groups.values()];
}

// Two workflows of GitHub Actions can each have a job with the same name, and one workflow can
// run for a push and for a pull request, or for a branch and for a tag, which can test different
// things. An Actions suite whose workflow is not known is kept apart from every other: better one failure too many than one
// hidden.
function keyOfCheck({ id, app, suiteId, run }: ListedCheckRun, workflows: WorkflowBySuite): string {
  if (app === null || suiteId === null) {
    return JSON.stringify(['run', id]);
  }
  const source = app.isGitHubActions ? (workflows.get(suiteId) ?? `suite ${suiteId}`) : '';
  return JSON.stringify(['check', app.id, source, run.name]);
}

// Endings that say neither that the check passed nor that it failed.
const NO_VERDICT: ReadonlySet<CheckOutcome> = new Set<CheckOutcome>(['skipped', 'neutral', 'stale', 'cancelled']);

function newestId(suite: ListedCheckRun[]): number {
  return Math.max(...suite.map(({ id }) => id));
}

// One suite can hold several jobs with the same name, and nothing says which of them is which
// in another suite. So a later suite takes the place of an earlier one only when it has at
// least as many runs of the check and every one of them has a verdict. When in doubt both
// stay: better one failure too many than one hidden.
function replaces(later: ListedCheckRun[], earlier: ListedCheckRun[]): boolean {
  const isLater = newestId(later) > newestId(earlier);
  const allHaveVerdict = later.every(({ run }) => !NO_VERDICT.has(run.outcome));
  return isLater && allHaveVerdict && later.length >= earlier.length;
}

// Inside a suite every run stays: GitHub has already left out its earlier attempts.
function runsThatCount(sameCheck: ListedCheckRun[]): ListedCheckRun[] {
  const suites = groupRuns(sameCheck, ({ suiteId }) => String(suiteId));
  // A suite that skipped the check altogether adds nothing to one that ran it.
  const suitesThatRan = suites.filter((suite) => suite.some(({ run }) => run.outcome !== 'skipped'));
  if (suitesThatRan.length === 0) {
    return suites[0] ?? [];
  }
  const kept = suitesThatRan.filter((suite) => !suitesThatRan.some((other) => replaces(other, suite)));
  return kept.flat();
}

// True when a name comes back in several suites of GitHub Actions, so that only the workflow
// can tell a second run from another check.
function needsWorkflows(runs: ListedCheckRun[]): boolean {
  const fromActions = runs.filter(({ app }) => app?.isGitHubActions === true);
  const sameName = groupRuns(fromActions, ({ run }) => run.name);
  return sameName.some((group) => new Set(group.map(({ suiteId }) => suiteId)).size > 1);
}

// Reads the first 100 workflow runs only. A suite that is not among them stays unknown.
async function readWorkflows(client: GitHubClient, commit: string): Promise<WorkflowBySuite> {
  client.planRequests(1);
  try {
    const raw = await client.get(`/actions/runs?head_sha=${commit}&per_page=100`, commitNotFound(client.repository, commit));
    const { workflow_runs: workflowRuns } = parseReply(WorkflowRunsSchema, raw, 'workflow runs');
    const workflows = new Map<number, string>();
    for (const { check_suite_id: suiteId, workflow_id: workflowId, event, head_branch: branch } of workflowRuns) {
      // Without the branch it is not known what was tested, so the suite stays unknown.
      if (typeof branch === 'string') {
        workflows.set(suiteId, JSON.stringify([workflowId, event, branch]));
      }
    }
    return workflows;
  } catch (error) {
    // A token can lack only the permission for this question.
    if (isAboutOneQuestion(error)) {
      return new Map();
    }
    throw error;
  }
}

export async function keepLatestRuns(client: GitHubClient, commit: string, runs: ListedCheckRun[]): Promise<CheckRun[]> {
  const workflows = needsWorkflows(runs) ? await readWorkflows(client, commit) : new Map<number, string>();
  const checks = groupRuns(runs, (listed) => keyOfCheck(listed, workflows));
  return checks.flatMap((sameCheck) => runsThatCount(sameCheck)).map(({ run }) => run);
}
