// Why a collection stopped: one typed code and one plain sentence per reason. No sentence
// repeats text GitHub sent, an underlying error's message (it can hold request headers) or
// the token: only names this code has checked, numbers and commit ids.
import type { RepositoryName } from '../../../../packages/contracts/src/repository-evidence.ts';

export type GitHubErrorCode =
  | 'token_malformed'
  | 'token_rejected'
  | 'access_refused'
  | 'allowance_used_up'
  | 'allowance_too_small'
  | 'blocked_for_now'
  | 'repository_not_found'
  | 'pull_request_not_found'
  | 'commit_not_found'
  | 'checks_not_visible'
  | 'not_processed'
  | 'default_branch_unusable'
  | 'repository_moved'
  | 'github_unavailable'
  | 'unexpected_status'
  | 'unexpected_reply'
  | 'reply_too_large'
  | 'request_timed_out'
  | 'network_error'
  | 'took_too_long'
  | 'too_many_pages'
  | 'too_many_pull_requests'
  | 'too_many_checks'
  | 'checks_incomplete'
  | 'evidence_too_large'
  | 'ref_not_found'
  | 'folder_not_found'
  | 'nothing_explains'
  | 'repository_empty'
  | 'material_unusable';

export class GitHubError extends Error {
  readonly code: GitHubErrorCode;

  constructor(code: GitHubErrorCode, message: string) {
    super(message);
    this.name = 'GitHubError';
    this.code = code;
  }
}

// Failures of one question whose answer can be left open, after which it is "not known". A
// comparison also lists changed files, so it can be too large or too slow for GitHub. Any
// other failure (no allowance left, a rejected token, no network) would end the next request
// too, so it ends the collection.
const ABOUT_ONE_QUESTION: ReadonlySet<GitHubErrorCode> = new Set<GitHubErrorCode>([
  'reply_too_large',
  'request_timed_out',
  'access_refused',
  'commit_not_found',
  'not_processed',
  'github_unavailable',
  'unexpected_status',
  'unexpected_reply',
]);

export function isAboutOneQuestion(error: unknown): boolean {
  return error instanceof GitHubError && ABOUT_ONE_QUESTION.has(error.code);
}

// GitHub answers no more requests for a while. What was read before is still good.
export function isRequestLimit(error: unknown): error is GitHubError {
  return error instanceof GitHubError && (error.code === 'allowance_used_up' || error.code === 'blocked_for_now');
}

function fullName(repository: RepositoryName): string {
  return `${repository.owner}/${repository.name}`;
}

// '2026-04-01 14:05 UTC'
function minuteInUtc(time: Date): string {
  return `${time.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

const FEWER_REQUESTS_ADVICE = 'ask for fewer pull requests with --since or --pulls';

// Without a token the allowance is 60 requests an hour, so a token is the first advice.
function allowanceAdvice(hasToken: boolean): string {
  return hasToken ? FEWER_REQUESTS_ADVICE : `set GITHUB_TOKEN for a larger allowance, or ${FEWER_REQUESTS_ADVICE}`;
}

export function tokenMalformed(variableName: string): GitHubError {
  return new GitHubError('token_malformed', `${variableName} holds a space, a line break or another character no GitHub token has; set it again. Nothing was sent.`);
}

export function tokenRejected(): GitHubError {
  return new GitHubError('token_rejected', 'GitHub does not accept the token (HTTP 401); it may have expired or been revoked.');
}

export function accessRefused(hasToken: boolean): GitHubError {
  const reason = hasToken
    ? 'the token may lack permission to read the repository, its pull requests, checks or commit statuses'
    : 'reading it may need a token in GITHUB_TOKEN';
  return new GitHubError('access_refused', `GitHub refused the request (HTTP 403); ${reason}.`);
}

export function allowanceUsedUp(resetAt: Date | null, hasToken: boolean): GitHubError {
  const when = resetAt === null ? 'It returns within the hour' : `It returns at ${minuteInUtc(resetAt)}`;
  return new GitHubError('allowance_used_up', `GitHub's hourly request allowance is used up. ${when}; ${allowanceAdvice(hasToken)}.`);
}

export function allowanceTooSmall(needed: number, remaining: number, resetAt: Date | null, hasToken: boolean): GitHubError {
  const until = resetAt === null ? 'this hour' : `until ${minuteInUtc(resetAt)}`;
  const message = `This collection needs at least ${needed} more requests, but GitHub allows only ${remaining} ${until}; ${allowanceAdvice(hasToken)}.`;
  return new GitHubError('allowance_too_small', message);
}

export function blockedForNow(retryAfterSeconds: number | null): GitHubError {
  const wait = retryAfterSeconds === null ? 'a few minutes' : `${retryAfterSeconds} seconds`;
  return new GitHubError('blocked_for_now', `GitHub is refusing requests for a short time; try again in ${wait}.`);
}

export function repositoryNotFound(repository: RepositoryName, hasToken: boolean): GitHubError {
  const whyHidden = hasToken ? 'it is private and the token cannot see it' : 'it is private and needs a token in GITHUB_TOKEN';
  return new GitHubError('repository_not_found', `GitHub has no repository ${fullName(repository)}, or ${whyHidden}.`);
}

export function pullRequestNotFound(repository: RepositoryName, number: number): GitHubError {
  return new GitHubError('pull_request_not_found', `${fullName(repository)} has no pull request ${number}, or the token cannot see it.`);
}

export function commitNotFound(repository: RepositoryName, commit: string): GitHubError {
  return new GitHubError('commit_not_found', `GitHub cannot find commit ${commit} of ${fullName(repository)}, so its state cannot be told.`);
}

// GitHub answers 404 for what a caller may not see, so this says nothing about the commit.
export function checksNotVisible(repository: RepositoryName, commit: string): GitHubError {
  const reason = 'this can mean that reading them needs a token with more permissions';
  return new GitHubError('checks_not_visible', `GitHub does not show the checks of commit ${commit} of ${fullName(repository)} (HTTP 404); ${reason}.`);
}

// GitHub understood the request but cannot answer it, for example about a commit it does not have.
export function notProcessed(): GitHubError {
  return new GitHubError('not_processed', 'GitHub could not process the request (HTTP 422).');
}

export function repositoryMoved(repository: RepositoryName): GitHubError {
  return new GitHubError('repository_moved', `The repository ${fullName(repository)} was renamed or moved; run again with its new name.`);
}

export function defaultBranchUnusable(repository: RepositoryName): GitHubError {
  const allowed = "letters, digits, '.', '_', '-' and '/'";
  return new GitHubError('default_branch_unusable', `The default branch of ${fullName(repository)} has a name this command cannot use; it accepts only ${allowed}.`);
}

export function githubUnavailable(status: number): GitHubError {
  return new GitHubError('github_unavailable', `GitHub could not answer (HTTP ${status}); try again later.`);
}

export function unexpectedStatus(status: number): GitHubError {
  return new GitHubError('unexpected_status', `GitHub gave an answer this command does not expect (HTTP ${status}).`);
}

// `what` and `problem` are written by this code, never taken from the reply.
export function unexpectedReply(what: string, problem: string): GitHubError {
  return new GitHubError('unexpected_reply', `GitHub's reply about ${what} cannot be used: ${problem}.`);
}

export function replyTooLarge(maxBytes: number): GitHubError {
  return new GitHubError('reply_too_large', `GitHub sent a reply larger than ${maxBytes / 1_000_000} MB, so it was not read further.`);
}

export function requestTimedOut(timeoutMs: number): GitHubError {
  return new GitHubError('request_timed_out', `GitHub did not answer a request within ${timeoutMs / 1_000} seconds; try again later.`);
}

export function networkError(): GitHubError {
  return new GitHubError('network_error', 'GitHub could not be reached; check the network connection.');
}

export function tookTooLong(totalTimeMs: number): GitHubError {
  return new GitHubError('took_too_long', `Collecting took longer than ${totalTimeMs / 60_000} minutes, so it was stopped; ${FEWER_REQUESTS_ADVICE}.`);
}

export function tooManyPages(maxPages: number): GitHubError {
  return new GitHubError('too_many_pages', `The window reaches past the ${maxPages} pages of pull requests this command reads; use a later --since, or name them with --pulls.`);
}

export function tooManyPullRequests(maxPullRequests: number): GitHubError {
  return new GitHubError('too_many_pull_requests', `The window holds more than ${maxPullRequests} pull requests, the most one file can hold; use a shorter window.`);
}

export function tooManyChecks(commit: string, maxChecks: number): GitHubError {
  return new GitHubError('too_many_checks', `Commit ${commit} has more than ${maxChecks} checks of one kind, the most this command reads.`);
}

export function checksIncomplete(commit: string): GitHubError {
  return new GitHubError('checks_incomplete', `GitHub listed fewer checks for commit ${commit} than it says there are, so its state cannot be told; try again.`);
}

export function evidenceTooLarge(maxChecks: number, maxCharacters: number): GitHubError {
  const limits = `${maxChecks} checks or ${maxCharacters / 1_000_000} MB of text in all`;
  return new GitHubError('evidence_too_large', `The pull requests hold more than ${limits}, the most one file can hold; ask for fewer with --since or --pulls.`);
}

// --- reading a repository to explain it ----------------------------------------------------

export function refNotFound(repository: RepositoryName): GitHubError {
  return new GitHubError('ref_not_found', `${fullName(repository)} has no branch, tag or commit with that name that can be read.`);
}

export function folderNotFound(repository: RepositoryName): GitHubError {
  return new GitHubError('folder_not_found', `${fullName(repository)} has no folder with that name, or it holds no files.`);
}

export function nothingExplains(repository: RepositoryName): GitHubError {
  return new GitHubError('nothing_explains', `Nothing was found in ${fullName(repository)} that says what it is: no README, no description and no comments that explain it.`);
}

export function materialUnusable(repository: RepositoryName): GitHubError {
  return new GitHubError('material_unusable', `${fullName(repository)} holds text that this command cannot pass on, so nothing was written.`);
}

// GitHub answers 409 when a repository has no commit yet.
export function repositoryEmpty(repository: RepositoryName): GitHubError {
  return new GitHubError('repository_empty', `The repository ${fullName(repository)} is empty.`);
}

const TOKEN_ADVICE = ', or set GITHUB_TOKEN for a larger allowance';

// The same refusals without the advice about pull requests, which only `collect` can follow.
export function readingStopped(error: GitHubError, hasToken: boolean): GitHubError {
  if (error.code === 'allowance_used_up' || error.code === 'allowance_too_small') {
    const message = `GitHub allows no more requests for now, so the repository could not be read; try again in an hour${hasToken ? '' : TOKEN_ADVICE}.`;
    return new GitHubError(error.code, message);
  }
  if (error.code === 'took_too_long') {
    return new GitHubError(error.code, 'GitHub took too long to answer, so reading the repository was stopped; try again later.');
  }
  return error;
}
