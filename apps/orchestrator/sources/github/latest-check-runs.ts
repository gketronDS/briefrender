// Keeps only the latest run of each check at one commit.
//
// GitHub lists the latest run of a check inside each "check suite". A second run of the same
// workflow is often a suite of its own, so a check that failed and later passed is listed
// twice. Two different checks can also share a name, and those must both stay.
import { z } from 'zod';
import { BoundedTextSchema, CountSchema } from '../../../../packages/contracts/src/repository-evidence.ts';
import type { CheckRun } from '../../../../packages/contracts/src/repository-evidence.ts';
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

// Which workflow, started by which event, each suite of GitHub Actions belongs to.
type WorkflowBySuite = ReadonlyMap<number, string>;

const WorkflowRunsSchema = z.object({
  workflow_runs: z.array(z.object({ check_suite_id: CountSchema, workflow_id: CountSchema, event: BoundedTextSchema })).max(100),
});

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
// run for a push and for a pull request, which test different code. An Actions suite whose
// workflow is not known is kept apart from every other: better one failure too many than one
// hidden.
function keyOfCheck({ id, app, suiteId, run }: ListedCheckRun, workflows: WorkflowBySuite): string {
  if (app === null || suiteId === null) {
    return JSON.stringify(['run', id]);
  }
  const source = app.isGitHubActions ? (workflows.get(suiteId) ?? `suite ${suiteId}`) : '';
  return JSON.stringify(['check', app.id, source, run.name]);
}

// Inside the latest suite every run stays: GitHub has already left out its earlier attempts.
// A skipped run gave no result, so it does not take the place of an earlier one that did.
function runsOfLatestSuite(sameCheck: ListedCheckRun[]): ListedCheckRun[] {
  const withResult = sameCheck.filter(({ run }) => run.outcome !== 'skipped');
  const candidates = withResult.length > 0 ? withResult : sameCheck;
  const latest = candidates.reduce((first, second) => (second.id > first.id ? second : first));
  return candidates.filter(({ suiteId }) => suiteId === latest.suiteId);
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
    return new Map(workflowRuns.map((run) => [run.check_suite_id, `workflow ${run.workflow_id} on ${run.event}`]));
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
  return checks.flatMap((sameCheck) => runsOfLatestSuite(sameCheck)).map(({ run }) => run);
}
