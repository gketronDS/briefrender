// The `collect` command: reads what a repository delivered, and in what state, and writes it
// to <folder>/repository-evidence.json. It only reads from GitHub and changes nothing there.
//
// Every refusal is one plain sentence. The token is used for the requests alone: it is never
// printed or written, and an unexpected error's message is never shown.
import { randomBytes } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { printableJson, quoted } from '../../../packages/contracts/src/printable-text.ts';
import type { PullRequestEvidence, RepositoryEvidence } from '../../../packages/contracts/src/repository-evidence.ts';
import { assessDelivery } from '../../orchestrator/sources/github/assess-delivery.ts';
import type { DeliveryAssessment } from '../../orchestrator/sources/github/assess-delivery.ts';
import { collectRepositoryEvidence } from '../../orchestrator/sources/github/collect-evidence.ts';
import { checkEvidenceSize } from '../../orchestrator/sources/github/evidence-budget.ts';
import { createGitHubClient } from '../../orchestrator/sources/github/github-client.ts';
import { GitHubError, tokenMalformed } from '../../orchestrator/sources/github/github-errors.ts';
import { newestCountWithoutToken } from '../../orchestrator/sources/github/request-cost.ts';
import type { CliIo } from './cli.ts';
import { parseCollectArguments } from './collect-arguments.ts';
import type { CollectArguments } from './collect-arguments.ts';
import { findUnwritableOutput } from './output-folder.ts';
import { fileSystemError } from './plan-files.ts';

export { COLLECT_USAGE_LINE } from './collect-arguments.ts';

export const EVIDENCE_FILE = 'repository-evidence.json';
// For what was read before GitHub's request limit stopped the run. It has a name of its own, so
// that it neither replaces an earlier whole file nor is taken for one.
const PARTIAL_EVIDENCE_FILE = 'repository-evidence.partial.json';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

// What the command may read from the outside world. The environment main.ts builds for the
// plan command fits this type too; tests pass their own, so no test can reach GitHub.
export interface CollectEnvironment {
  env: Readonly<Record<string, string | undefined>>;
  fetch: typeof fetch;
  // The clock; the real one when absent.
  now?: () => Date;
}

// The first of the two variables that is set. A token with a character that cannot stand in a
// header is refused here, because fetch would name the whole header, token included, in its
// error.
export function readToken(env: CollectEnvironment['env']): string | null {
  for (const variableName of ['GITHUB_TOKEN', 'GH_TOKEN']) {
    const token = env[variableName];
    if (token === undefined || token === '') {
      continue;
    }
    if (!/^[\x21-\x7e]+$/.test(token)) {
      throw tokenMalformed(variableName);
    }
    return token;
  }
  return null;
}

// Without a token GitHub allows so few requests that the usual number of newest pull requests
// would not fit; fewer are read instead. Dates and numbers that were asked for stay as asked.
function selectionThatFits(args: CollectArguments, hasToken: boolean): CollectArguments['selection'] {
  if (hasToken || args.selection.kind !== 'newest') {
    return args.selection;
  }
  return { kind: 'newest', count: newestCountWithoutToken() };
}

// The exact text of the file. Titles are other people's text: escaping keeps the file safe to
// show in a terminal, and the JSON means exactly the same.
function evidenceText(evidence: RepositoryEvidence): string {
  const text = `${printableJson(evidence, 2)}\n`;
  checkEvidenceSize(text);
  return text;
}

// Written under a temporary name and renamed, so a reader never sees half a file.
async function writeEvidence(folder: string, fileName: string, text: string): Promise<string> {
  await mkdir(folder, { recursive: true });
  const path = join(folder, fileName);
  const temporaryPath = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(temporaryPath, text);
    await rename(temporaryPath, path);
  } finally {
    await rm(temporaryPath, { force: true });
  }
  return path;
}

const MAX_BRANCHES_SHOWN = 5;

// Up to five branch names, each once. They were written by other people, so they are escaped.
function branchList(pullRequests: PullRequestEvidence[]): string {
  const names = [...new Set(pullRequests.map((pullRequest) => pullRequest.base_branch))];
  const shown = names.slice(0, MAX_BRANCHES_SHOWN).map((name) => quoted(name)).join(', ');
  const hiddenCount = names.length - MAX_BRANCHES_SHOWN;
  return hiddenCount > 0 ? `${shown} and ${hiddenCount} more` : shown;
}

// Names the pull requests of any state with a commit GitHub no longer has, or null.
function unavailableLine(pullRequests: PullRequestEvidence[]): string | null {
  const isUnavailable = ({ checks }: PullRequestEvidence) => [checks.merge_commit, checks.head_commit].some((atCommit) => atCommit?.summary === 'unavailable');
  const numbers = pullRequests.filter(isUnavailable).map((pullRequest) => pullRequest.number);
  return numbers.length === 0 ? null : `Checks not known, because GitHub no longer has a commit of ${numberList(numbers)}`;
}

// 'pull request 3' or 'pull requests 3, 12'
function numberList(numbers: number[]): string {
  return `${numbers.length === 1 ? 'pull request' : 'pull requests'} ${numbers.join(', ')}`;
}

// What became of the merged pull requests: undone since, and in a release or not.
function afterMergeLines(merged: PullRequestEvidence[]): string[] {
  const lines: string[] = [];
  const reverted = merged.filter((each) => each.revert?.state === 'reverted').map((each) => each.number);
  if (reverted.length > 0) {
    lines.push(`Reverted after merging: ${numberList(reverted)}`);
  }
  // One that did not reach the default branch cannot have been reverted there.
  const revertUnknown = merged.filter((each) => each.revert?.state === 'unknown' && each.reached_default_branch !== false).map((each) => each.number);
  if (revertUnknown.length > 0) {
    lines.push(`Not known whether reverted: ${numberList(revertUnknown)}`);
  }

  // A release can hold a change together with its revert, so a reverted one is not counted.
  const kept = merged.filter((each) => each.revert?.state !== 'reverted');
  const countRelease = (state: 'released' | 'not_released' | 'unknown') => kept.filter((each) => each.release?.state === state).length;
  const all = `the ${kept.length} merged ${kept.length === 1 ? 'pull request' : 'pull requests'}${reverted.length > 0 ? ' left after the reverted ones' : ''}`;
  const unknownCount = countRelease('unknown');
  if (kept.length > 0 && unknownCount === kept.length) {
    lines.push(`Releases: not known for ${unknownCount} of ${all}`);
  } else if (kept.length > 0) {
    const inOne = countRelease('released');
    lines.push(`Releases: ${inOne} of ${all} ${inOne === 1 ? 'is' : 'are'} in one, ${countRelease('not_released')} not, ${unknownCount} not known`);
  }
  return lines;
}

function summaryLines(evidence: RepositoryEvidence, requestCount: number): string[] {
  const pullRequests = evidence.pull_requests;
  const defaultBranch = evidence.repository.default_branch;
  const context = { defaultBranch, collectedAt: evidence.collected_at };
  const assessed = pullRequests.map((pullRequest) => ({ pullRequest, assessment: assessDelivery(pullRequest, context).assessment }));
  const withAssessment = (assessment: DeliveryAssessment) => assessed.filter((each) => each.assessment === assessment).map((each) => each.pullRequest);
  const count = (assessment: DeliveryAssessment) => withAssessment(assessment).length;

  const merged = pullRequests.filter((pullRequest) => pullRequest.state === 'merged');
  const mergedCount = merged.length;
  const { owner, name } = evidence.repository;
  const noun = pullRequests.length === 1 ? 'pull request' : 'pull requests';
  const lines = [
    `Collected ${pullRequests.length} ${noun} from ${owner}/${name}: ${mergedCount} merged, ${count('in_progress')} open, ${count('dropped')} closed without merging`,
  ];

  // Without this line a default run could be taken for the repository's whole history.
  if (evidence.incomplete_reason === 'newest_limit') {
    lines.push(`These are only the ${pullRequests.length} most recently updated; the repository has more`);
  }
  const notReadCount = evidence.not_read?.length ?? 0;
  if (notReadCount > 0) {
    const missing = notReadCount === 1 ? '1 more pull request' : `${notReadCount} more pull requests`;
    const them = notReadCount === 1 ? 'it' : 'them';
    lines.push(`This is only a part: ${missing} could not be read; the file names ${them} under not_read`);
  }
  const elsewhere = withAssessment('merged_elsewhere');
  const reachUnknown = withAssessment('merged_reach_unknown');
  const revertedCount = count('delivered_then_reverted');
  const reachedCount = mergedCount - elsewhere.length - reachUnknown.length - revertedCount;
  if (reachedCount > 0) {
    const unavailableCount = count('delivered_checks_unavailable');
    const notKnown = unavailableCount === 0 ? '' : `, ${unavailableCount} not known`;
    const ones = reachedCount === 1 ? 'one' : 'ones';
    const notCounted = revertedCount === 0 ? '' : `, not counting ${revertedCount} reverted`;
    lines.push(
      `Checks of the ${reachedCount} merged ${ones} that reached ${defaultBranch}${notCounted}: ${count('delivered_and_checked')} passed, ` +
        `${count('delivered_checked_before_merge')} passed only before merging, ${count('delivered_checks_failing')} failing, ` +
        `${count('delivered_checks_pending')} pending, ${count('delivered_unchecked')} with no checks${notKnown}`,
    );
  }
  if (elsewhere.length > 0) {
    lines.push(`Merged elsewhere, merge commit not in ${defaultBranch}: ${elsewhere.length}, into ${branchList(elsewhere)}`);
  }
  if (reachUnknown.length > 0) {
    lines.push(`Merged elsewhere, not known whether the merge commit is in ${defaultBranch}: ${reachUnknown.length}, into ${branchList(reachUnknown)}`);
  }
  const unavailable = unavailableLine(pullRequests);
  if (unavailable !== null) {
    lines.push(unavailable);
  }
  lines.push(...afterMergeLines(merged));
  lines.push(`Made ${requestCount} requests to GitHub`);
  return lines;
}

// argv is what follows 'collect'.
export async function runCollectCommand(argv: string[], io: CliIo, environment: CollectEnvironment): Promise<number> {
  const parsed = parseCollectArguments(argv);
  if ('refusal' in parsed) {
    io.stderr.write(`${parsed.refusal.message}\n`);
    return EXIT_USAGE;
  }
  const args = parsed.args;

  // Before the first request: finding this out afterwards would waste the requests.
  const unwritable = (await findUnwritableOutput(args.folder, EVIDENCE_FILE)) ?? (await findUnwritableOutput(args.folder, PARTIAL_EVIDENCE_FILE));
  if (unwritable !== null) {
    io.stderr.write(`Cannot write output: ${unwritable.path} (${unwritable.code})\n`);
    return EXIT_FAILED;
  }

  let evidence: RepositoryEvidence;
  let text: string;
  let requestCount: number;
  let limitReached: GitHubError | null;
  try {
    const token = readToken(environment.env);
    const client = createGitHubClient({ repository: args.repository, fetch: environment.fetch, token });
    const selection = selectionThatFits(args, token !== null);
    if (token === null && selection.kind === 'newest') {
      io.stdout.write(`No token: reading the newest ${selection.count}\n`);
    }
    const now = environment.now ?? (() => new Date());
    evidence = await collectRepositoryEvidence(client, { selection, now });
    text = evidenceText(evidence);
    requestCount = client.requestCount();
    limitReached = client.limitReached();
  } catch (error) {
    if (!(error instanceof GitHubError)) throw error;
    io.stderr.write(`${error.message}\n`);
    return EXIT_FAILED;
  }

  // The pull requests come first, so a limit reached after them leaves the list whole: only some
  // answers about releases and reverts are then 'unknown'.
  const isPart = evidence.incomplete_reason === 'request_limit';

  let evidencePath: string;
  try {
    evidencePath = await writeEvidence(args.folder, isPart ? PARTIAL_EVIDENCE_FILE : EVIDENCE_FILE, text);
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    io.stderr.write(`Cannot write output: ${fileError.path ?? args.folder} (${fileError.code})\n`);
    return EXIT_FAILED;
  }

  const lines = summaryLines(evidence, requestCount);
  if (limitReached !== null && !isPart) {
    lines.push("GitHub's request limit was reached before all releases and reverts were read");
  }
  for (const line of [...lines, `Wrote ${evidencePath}`]) {
    io.stdout.write(`${line}\n`);
  }
  if (limitReached !== null && isPart) {
    io.stderr.write(`${limitReached.message}\n`);
    return EXIT_FAILED;
  }
  return EXIT_OK;
}
