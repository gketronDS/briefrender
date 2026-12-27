// The repository evidence contract: what a repository's pull requests delivered, and in what
// state, as `collect` writes it to repository-evidence.json. Like deck.ts, field names are
// snake_case because they are the on-disk format, and objects are "loose" so unknown keys from
// a newer writer survive. Every known string and list is bounded: the text in it (titles,
// labels, check names) was written by other people.
import { z } from 'zod';
import { summarizeChecks } from './check-summary.ts';
import { checkSchemaVersion } from './deck.ts';

export const REPOSITORY_EVIDENCE_SCHEMA_VERSION = 1;

export const MAX_PULL_REQUESTS = 300;
export const MAX_CHECK_RUNS = 1_000;
// In one file, at every commit of every pull request together.
export const MAX_TOTAL_CHECKS = 100_000;
export const MAX_LABELS = 200;
// Generous on purpose: GitHub's own limits are lower, so only a reply that did not come from
// GitHub as we know it goes past them.
export const MAX_TEXT_LENGTH = 1_000;

// The characters GitHub allows in an owner's and a repository's name. Both are put into
// request paths, so nothing here may let '/', '%', '?', '#' or a '..' name through.
export const OwnerNameSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/);
export const RepositoryNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9._-]{1,100}$/)
  .refine((name) => name !== '.' && name !== '..', 'not a repository name');

// The branch names this code puts into a request path. Narrower than Git's own rules: letters,
// digits, '.', '_', '-' and '/', where no part between slashes is empty or starts with '.'.
export const BranchNameSchema = z
  .string()
  .max(255)
  .regex(/^[A-Za-z0-9._/-]+$/)
  .refine((name) => !name.includes('..') && name.split('/').every((part) => part !== '' && !part.startsWith('.')), 'not a usable branch name');

// A Git commit id: 40 hexadecimal characters (SHA-1) or 64 (SHA-256).
export const CommitIdSchema = z.string().regex(/^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/);
export const PullRequestNumberSchema = z.number().int().min(1).max(999_999_999);
export const TimestampSchema = z.string().max(40).pipe(z.iso.datetime());
export const BoundedTextSchema = z.string().max(MAX_TEXT_LENGTH);
export const CountSchema = z.number().int().min(0);

export const CheckOutcomeSchema = z.enum([
  'success',
  'failure',
  'error',
  'timed_out',
  'cancelled',
  'action_required',
  'startup_failure',
  'neutral',
  'skipped',
  'stale',
  // Not finished yet.
  'pending',
  // Finished, but with a result this version does not know.
  'unknown',
]);

export const CheckRunSchema = z.looseObject({ name: BoundedTextSchema, outcome: CheckOutcomeSchema });

// See check-summary.ts for the rule. 'unavailable' does not come from the rule: it means that
// the checks could not be read, so nothing is known about them.
export const ChecksSummarySchema = z.enum(['passed', 'failed', 'pending', 'none', 'unavailable']);

// The checks read at one commit.
export const CommitChecksSchema = z
  .looseObject({
    commit: CommitIdSchema,
    summary: ChecksSummarySchema,
    // Why the checks are 'unavailable'; absent otherwise. 'commit_not_found': GitHub no longer
    // has the commit.
    unavailable_reason: z.enum(['commit_not_found']).optional(),
    runs: z.array(CheckRunSchema).max(MAX_CHECK_RUNS * 2), // check runs and commit statuses together
  })
  .refine((checks) => (checks.summary === 'unavailable') === (checks.unavailable_reason !== undefined), {
    path: ['unavailable_reason'],
    message: 'must be given for unavailable checks and only for them',
  })
  .refine((checks) => (checks.summary === 'unavailable' ? checks.runs.length === 0 : checks.summary === summarizeChecks(checks.runs)), {
    path: ['summary'],
    message: 'does not follow from the runs',
  });

// Kept apart, because they answer different questions: the merge commit is what was delivered,
// and the head commit is where most projects run their tests, before the merge.
export const ChecksSchema = z.looseObject({
  // Null for a pull request that was not merged, or when GitHub names no merge commit.
  merge_commit: CommitChecksSchema.nullable(),
  // The last commit of the pull request's own branch. The same as the merge commit's checks
  // when the merge made no commit of its own.
  head_commit: CommitChecksSchema,
});

export const MAX_RELEASES = 100;

// A published release. Drafts are not kept: they are not out.
export const ReleaseSchema = z.looseObject({
  tag: BoundedTextSchema,
  name: BoundedTextSchema.nullable(),
  published_at: TimestampSchema,
  // GitHub's mark for a version that is not final, such as a beta.
  prerelease: z.boolean(),
});

// Is a merged change in a release? 'unknown' includes a repository that publishes no releases:
// nothing can be said about it, so it must not be told as "not released yet".
export const ChangeReleaseSchema = z.discriminatedUnion('state', [
  // The first release found, prereleases aside, that contains the merge commit.
  z.looseObject({ state: z.literal('released'), tag: BoundedTextSchema }),
  z.looseObject({ state: z.literal('not_released') }),
  z.looseObject({ state: z.literal('unknown') }),
]);

// Was a merged change undone later? Only commit messages say so. 'not_found' therefore means
// that no message names the change, not that its code is still there.
export const ChangeRevertSchema = z.discriminatedUnion('state', [
  z.looseObject({ state: z.literal('reverted'), commit: CommitIdSchema, committed_at: TimestampSchema }),
  z.looseObject({ state: z.literal('not_found') }),
  z.looseObject({ state: z.literal('unknown') }),
]);

export const PullRequestEvidenceSchema = z
  .looseObject({
    // `github:<owner>/<name>#<number>`; see pullRequestId.
    id: z.string().max(200),
    number: PullRequestNumberSchema,
    title: BoundedTextSchema,
    url: z.string().max(300),
    state: z.enum(['merged', 'open', 'closed_unmerged']),
    draft: z.boolean(),
    created_at: TimestampSchema,
    updated_at: TimestampSchema,
    merged_at: TimestampSchema.nullable(),
    closed_at: TimestampSchema.nullable(),
    base_branch: BoundedTextSchema,
    head_commit: CommitIdSchema,
    // Null unless the pull request was merged.
    merge_commit: CommitIdSchema.nullable(),
    // Whether the merged change is contained in the repository's default branch. Null when that
    // is not known, and always null for a pull request that was not merged.
    reached_default_branch: z.boolean().nullable(),
    // Null when the author's account no longer exists.
    author_login: BoundedTextSchema.nullable(),
    labels: z.array(BoundedTextSchema).max(MAX_LABELS),
    // Present only when the sizes were asked for.
    changed_files: CountSchema.optional(),
    additions: CountSchema.optional(),
    deletions: CountSchema.optional(),
    checks: ChecksSchema,
    // Only on a merged pull request. Absent in a file from before these were collected.
    release: ChangeReleaseSchema.optional(),
    revert: ChangeRevertSchema.optional(),
  })
  .refine((pullRequest) => pullRequest.state === 'merged' || (pullRequest.release === undefined && pullRequest.revert === undefined), {
    path: ['release'],
    message: 'and "revert" must be absent unless the pull request was merged',
  })
  .refine((pullRequest) => (pullRequest.state === 'merged') === (pullRequest.merged_at !== null), {
    path: ['merged_at'],
    message: 'must be set for a merged pull request and only for one',
  })
  .refine((pullRequest) => pullRequest.state !== 'closed_unmerged' || pullRequest.closed_at !== null, {
    path: ['closed_at'],
    message: 'must be set for a closed pull request',
  })
  .refine((pullRequest) => pullRequest.state === 'merged' || pullRequest.reached_default_branch === null, {
    path: ['reached_default_branch'],
    message: 'must be null unless the pull request was merged',
  })
  .refine(({ checks, head_commit }) => checks.head_commit.commit === head_commit, {
    path: ['checks', 'head_commit', 'commit'],
    message: "must be the pull request's head commit",
  })
  .refine(({ checks, merge_commit }) => (checks.merge_commit?.commit ?? null) === merge_commit, {
    path: ['checks', 'merge_commit', 'commit'],
    message: "must be the pull request's merge commit",
  })
  // A merge can add no commit of its own. The one commit then has one result, recorded twice.
  .refine(({ checks }) => checks.merge_commit?.commit !== checks.head_commit.commit || JSON.stringify(checks.merge_commit) === JSON.stringify(checks.head_commit), {
    path: ['checks'],
    message: 'must hold the same result twice when both are at the same commit',
  });

// How the pull requests were chosen.
export const SelectionSchema = z.discriminatedUnion('kind', [
  // The most recently updated, at most `count` of them.
  z.looseObject({ kind: z.literal('newest'), count: z.number().int().min(1).max(MAX_PULL_REQUESTS) }),
  // Everything between two times; null leaves that end open.
  z.looseObject({ kind: z.literal('window'), since: TimestampSchema.nullable(), until: TimestampSchema.nullable() }),
  // Exactly these, and nothing is known about any other.
  z.looseObject({ kind: z.literal('numbers'), numbers: z.array(PullRequestNumberSchema).min(1).max(MAX_PULL_REQUESTS) }),
]);

export const RepositorySchema = z.looseObject({
  host: z.literal('github.com'),
  owner: OwnerNameSchema,
  name: RepositoryNameSchema,
  default_branch: BranchNameSchema,
});

// ISO times; both ends are inside the window, and null leaves that end open.
export interface TimeWindow {
  since: string | null;
  until: string | null;
}

type DatedPullRequest = Pick<PullRequestEvidence, 'state' | 'updated_at' | 'merged_at' | 'closed_at'>;

// The time that places a pull request in the window: when it was merged or dropped, or, while
// it is open, when it last changed.
function decidingTime(facts: DatedPullRequest): number {
  if (facts.state === 'merged') {
    return Date.parse(facts.merged_at ?? facts.updated_at);
  }
  if (facts.state === 'closed_unmerged') {
    return Date.parse(facts.closed_at ?? facts.updated_at);
  }
  return Date.parse(facts.updated_at);
}

// Times are compared as numbers: GitHub writes whole seconds and the window has milliseconds,
// so comparing them as text could go wrong at the edges.
export function isInWindow(facts: DatedPullRequest, window: TimeWindow): boolean {
  const time = decidingTime(facts);
  const isAfterStart = window.since === null || time >= Date.parse(window.since);
  const isBeforeEnd = window.until === null || time <= Date.parse(window.until);
  return isAfterStart && isBeforeEnd;
}

// `coveredNumbers` are the pull requests in the file and those it says it could not read.
function matchesSelection(selection: Selection, coveredNumbers: number[]): boolean {
  if (selection.kind === 'newest') {
    return coveredNumbers.length <= selection.count;
  }
  if (selection.kind === 'numbers') {
    const named = new Set(selection.numbers);
    return named.size === coveredNumbers.length && coveredNumbers.every((number) => named.has(number));
  }
  return true;
}

interface EvidenceNumbers {
  pull_requests: { number: number }[];
  not_read?: number[];
}

function coveredNumbers(evidence: EvidenceNumbers): number[] {
  const inFile = evidence.pull_requests.map((pullRequest) => pullRequest.number);
  return [...inFile, ...(evidence.not_read ?? [])];
}

// Each number once and in order, and none that is in the file after all.
function isListOfMissing({ pull_requests: pullRequests, not_read: notRead = [] }: EvidenceNumbers): boolean {
  const inFile = new Set(pullRequests.map((pullRequest) => pullRequest.number));
  return notRead.every((number, index) => number > (notRead[index - 1] ?? 0) && !inFile.has(number));
}

export const RepositoryEvidenceSchema = z
  .looseObject({
    schema_version: z.number().int().default(REPOSITORY_EVIDENCE_SCHEMA_VERSION),
    repository: RepositorySchema,
    collected_at: TimestampSchema,
    selection: SelectionSchema,
    // False when a limit cut the list short, with the reason beside it. This is about the list
    // only. True means that no pull request the selection covers was left out, not that these
    // are all the repository's pull requests, and not that all their checks could be read: look
    // for the summary 'unavailable' in each one's checks.
    complete: z.boolean(),
    // 'newest_limit': the repository has more pull requests than the selection's count.
    // 'request_limit': GitHub's limit on requests stopped the run; `not_read` says what is missing.
    incomplete_reason: z.enum(['newest_limit', 'request_limit']).nullable(),
    // The numbers the selection covers that could not be read. Only with 'request_limit'.
    not_read: z.array(PullRequestNumberSchema).min(1).max(MAX_PULL_REQUESTS).optional(),
    // The newest published releases, newest first. Absent when they were not read.
    releases: z.array(ReleaseSchema).max(MAX_RELEASES).optional(),
    // Sorted by number, each number once.
    pull_requests: z.array(PullRequestEvidenceSchema).max(MAX_PULL_REQUESTS),
  })
  .refine((evidence) => evidence.complete === (evidence.incomplete_reason === null), {
    path: ['incomplete_reason'],
    message: 'must be given for an incomplete list and only for one',
  })
  .refine((evidence) => evidence.incomplete_reason !== 'newest_limit' || evidence.selection.kind === 'newest', {
    path: ['incomplete_reason'],
    message: 'does not fit the selection',
  })
  .refine((evidence) => (evidence.incomplete_reason === 'request_limit') === (evidence.not_read !== undefined), {
    path: ['not_read'],
    message: 'must be given when the request limit stopped the run and only then',
  })
  .refine((evidence) => isListOfMissing(evidence), {
    path: ['not_read'],
    message: 'must be sorted, each number once, and name none that is in the file',
  })
  .refine((evidence) => matchesSelection(evidence.selection, coveredNumbers(evidence)), {
    path: ['selection'],
    message: 'does not fit the pull requests listed',
  })
  .superRefine((evidence, context) => {
    const totalChecks = evidence.pull_requests.reduce((sum, { checks }) => sum + (checks.merge_commit?.runs.length ?? 0) + checks.head_commit.runs.length, 0);
    if (totalChecks > MAX_TOTAL_CHECKS) {
      context.addIssue({ code: 'custom', path: ['pull_requests'], message: `must not hold more than ${MAX_TOTAL_CHECKS} checks in all` });
    }
    let previousNumber = 0;
    for (const [index, pullRequest] of evidence.pull_requests.entries()) {
      const { id, number, url } = pullRequest;
      const isMergedIntoDefault = pullRequest.state === 'merged' && pullRequest.base_branch === evidence.repository.default_branch;
      if (isMergedIntoDefault && pullRequest.reached_default_branch !== true) {
        context.addIssue({ code: 'custom', path: ['pull_requests', index, 'reached_default_branch'], message: 'must be true when merged into the default branch' });
      }
      // Without a merge commit there is nothing to look for in the default branch.
      if (!isMergedIntoDefault && pullRequest.merge_commit === null && pullRequest.reached_default_branch !== null) {
        context.addIssue({ code: 'custom', path: ['pull_requests', index, 'reached_default_branch'], message: 'cannot be known without a merge commit' });
      }
      if (evidence.selection.kind === 'window' && !isInWindow(pullRequest, evidence.selection)) {
        context.addIssue({ code: 'custom', path: ['pull_requests', index], message: "is outside the file's window" });
      }
      if (number <= previousNumber) {
        context.addIssue({ code: 'custom', path: ['pull_requests', index, 'number'], message: 'must be sorted, each number once' });
      }
      if (id !== pullRequestId(evidence.repository, number)) {
        context.addIssue({ code: 'custom', path: ['pull_requests', index, 'id'], message: 'does not match the repository and number' });
      }
      if (url !== pullRequestUrl(evidence.repository, number)) {
        context.addIssue({ code: 'custom', path: ['pull_requests', index, 'url'], message: 'does not match the repository and number' });
      }
      previousNumber = number;
    }
  });

export type CheckOutcome = z.output<typeof CheckOutcomeSchema>;
export type CheckRun = z.output<typeof CheckRunSchema>;
export type ChecksSummary = z.output<typeof ChecksSummarySchema>;
export type CommitChecks = z.output<typeof CommitChecksSchema>;
export type Checks = z.output<typeof ChecksSchema>;
export type Release = z.output<typeof ReleaseSchema>;
export type ChangeRelease = z.output<typeof ChangeReleaseSchema>;
export type ChangeRevert = z.output<typeof ChangeRevertSchema>;
export type Selection = z.output<typeof SelectionSchema>;
export type PullRequestEvidence = z.output<typeof PullRequestEvidenceSchema>;
export type RepositoryEvidence = z.output<typeof RepositoryEvidenceSchema>;

export interface RepositoryName {
  owner: string;
  name: string;
}

export function pullRequestId(repository: RepositoryName, number: number): string {
  return `github:${repository.owner}/${repository.name}#${number}`;
}

export function pullRequestUrl(repository: RepositoryName, number: number): string {
  return `https://github.com/${repository.owner}/${repository.name}/pull/${number}`;
}

// Why a file cannot be used, in one plain sentence. It names the first field that does not fit
// and never repeats the file's content, which can be anything.
export class RepositoryEvidenceError extends Error {
  readonly code = 'evidence_unusable';

  constructor(problem: string) {
    super(`This is not a repository evidence file that this version can use (${problem}); collect it again.`);
    this.name = 'RepositoryEvidenceError';
  }
}

function describeFirstProblem(issue: z.core.$ZodIssue | undefined): string {
  // The path holds only list positions and field names from the schemas above.
  const field = issue?.path.join('.') ?? '';
  if (field === '') {
    return 'it is not a JSON object';
  }
  // The messages of our own rules ('custom') are plain; zod's own are written for programmers.
  return issue?.code === 'custom' ? `its field "${field}": ${issue.message}` : `its field "${field}" is missing or not usable`;
}

// Reads the evidence from parsed JSON, with the same schema_version rule as parseDeck. A file
// that does not fit, one in an earlier format included, throws a RepositoryEvidenceError.
export function parseRepositoryEvidence(raw: unknown): RepositoryEvidence {
  try {
    checkSchemaVersion(raw);
  } catch {
    throw new RepositoryEvidenceError('its field "schema_version" is missing or not usable');
  }
  const parsed = RepositoryEvidenceSchema.safeParse(raw);
  if (!parsed.success) {
    throw new RepositoryEvidenceError(describeFirstProblem(parsed.error.issues[0]));
  }
  return parsed.data;
}
