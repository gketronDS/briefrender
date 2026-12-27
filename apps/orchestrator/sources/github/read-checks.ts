// Reads the checks at both commits of a merged pull request, the merge commit and the head
// commit, or at the head commit alone of one that was not merged.
import { z } from 'zod';
import { BoundedTextSchema, CountSchema, MAX_CHECK_RUNS } from '../../../../packages/contracts/src/repository-evidence.ts';
import type { CheckRun, Checks, CommitChecks } from '../../../../packages/contracts/src/repository-evidence.ts';
import type { GitHubClient } from './github-client.ts';
import { GitHubError, checksIncomplete, checksNotVisible, tooManyChecks } from './github-errors.ts';
import { keepLatestRuns } from './latest-check-runs.ts';
import type { ListedCheckRun } from './latest-check-runs.ts';
import { parseReply } from './parse-reply.ts';
import { checkRunOutcome, commitStatusOutcome, summarizeChecks } from './summarize-checks.ts';

const CHECKS_PER_PAGE = 100;

const CheckRunsPageSchema = z.object({
  total_count: CountSchema,
  check_runs: z
    .array(
      z.object({
        id: CountSchema,
        name: BoundedTextSchema,
        status: BoundedTextSchema,
        conclusion: BoundedTextSchema.nullable(),
        app: z.object({ id: CountSchema, slug: BoundedTextSchema.nullish() }).nullish(),
        check_suite: z.object({ id: CountSchema }).nullish(),
      }),
    )
    .max(CHECKS_PER_PAGE),
});
// The reply's own top-level `state` is not read: it says 'pending' when there are no statuses.
const StatusesPageSchema = z.object({
  total_count: CountSchema,
  statuses: z.array(z.object({ context: BoundedTextSchema, state: BoundedTextSchema })).max(CHECKS_PER_PAGE),
});

interface ChecksPage<Listed> {
  totalCount: number;
  // By what makes each one distinct. Two check runs can have the same name, so they go by id;
  // for statuses GitHub reports only the latest of each context.
  listed: [key: string, listed: Listed][];
}

function parseCheckRunsPage(raw: unknown): ChecksPage<ListedCheckRun> {
  const page = parseReply(CheckRunsPageSchema, raw, 'check runs');
  const listed = page.check_runs.map(({ id, name, status, conclusion, app, check_suite: suite }): [string, ListedCheckRun] => {
    const run = { name, outcome: checkRunOutcome(status, conclusion) };
    const madeBy = app ? { id: app.id, isGitHubActions: app.slug === 'github-actions' } : null;
    return [String(id), { id, app: madeBy, suiteId: suite?.id ?? null, run }];
  });
  return { totalCount: page.total_count, listed };
}

function parseStatusesPage(raw: unknown): ChecksPage<CheckRun> {
  const page = parseReply(StatusesPageSchema, raw, 'commit statuses');
  const listed = page.statuses.map((status): [string, CheckRun] => {
    return [status.context, { name: status.context, outcome: commitStatusOutcome(status.state) }];
  });
  return { totalCount: page.total_count, listed };
}

// Reads every page of one kind of check. A partial list is refused rather than summarised:
// the check that failed could be among the missing ones.
async function readAllPages<Listed>(
  client: GitHubClient,
  commit: string,
  kind: 'check-runs' | 'status',
  parsePage: (raw: unknown) => ChecksPage<Listed>,
): Promise<Listed[]> {
  // A check that finishes while the pages are read can move the others, so one can be listed
  // twice and another not at all. Counting the distinct ones notices that.
  const found = new Map<string, Listed>();
  // The largest total any page gave, so that a later page with a smaller one cannot hide a check.
  let expectedCount = 0;
  for (let page = 1; ; page += 1) {
    const pageSuffix = page === 1 ? '' : `&page=${page}`;
    const path = `/commits/${commit}/${kind}?per_page=${CHECKS_PER_PAGE}${pageSuffix}`;
    const { totalCount, listed } = parsePage(await client.get(path, checksNotVisible(client.repository, commit)));
    expectedCount = Math.max(expectedCount, totalCount);
    if (expectedCount > MAX_CHECK_RUNS) {
      throw tooManyChecks(commit, MAX_CHECK_RUNS);
    }
    if (page === 1 && expectedCount > CHECKS_PER_PAGE) {
      // Only now is it known that this commit needs more requests than were planned for it.
      client.planRequests(Math.ceil(expectedCount / CHECKS_PER_PAGE) - 1);
    }
    const countBefore = found.size;
    for (const [key, item] of listed) {
      found.set(key, item);
    }
    if (found.size >= expectedCount) {
      return [...found.values()];
    }
    // Also what ends the loop: every page that does not end it adds at least one new check.
    if (found.size === countBefore) {
      throw checksIncomplete(commit);
    }
  }
}

async function readChecksAt(client: GitHubClient, commit: string): Promise<CommitChecks> {
  // One after the other, so that a pull request never has two requests in flight and the
  // limit on requests at once is simply the number of pull requests read at once.
  const listedRuns = await readAllPages(client, commit, 'check-runs', parseCheckRunsPage);
  const checkRuns = await keepLatestRuns(client, commit, listedRuns);
  const statuses = await readAllPages(client, commit, 'status', parseStatusesPage);
  const runs = [...checkRuns, ...statuses];
  return { commit, summary: summarizeChecks(runs), runs };
}

// A commit can be gone, for example after its branch was rewritten. That says nothing about
// the other commits, so it is recorded; any other failure ends the collection. GitHub answers
// 422 when asked for the check runs of a commit it does not have.
async function readChecksIfFound(client: GitHubClient, commit: string): Promise<CommitChecks> {
  try {
    return await readChecksAt(client, commit);
  } catch (error) {
    if (error instanceof GitHubError && error.code === 'not_processed') {
      return { commit, summary: 'unavailable', unavailable_reason: 'commit_not_found', runs: [] };
    }
    throw error;
  }
}

export async function readChecks(client: GitHubClient, commits: { head_commit: string; merge_commit: string | null }): Promise<Checks> {
  const { head_commit: headCommit, merge_commit: mergeCommit } = commits;
  const atMerge = mergeCommit === null ? null : await readChecksIfFound(client, mergeCommit);
  // A merge can add no commit of its own; then there is no other commit to look at.
  const atHead = atMerge !== null && mergeCommit === headCommit ? atMerge : await readChecksIfFound(client, headCommit);
  return { merge_commit: atMerge, head_commit: atHead };
}
