// Reads what a reply that is not a success says: whether the request was refused and why, and
// how many more requests GitHub allows. The status and the headers decide, except for one case
// that only the message in the body tells.
import type { RepositoryName } from '../../../../packages/contracts/src/repository-evidence.ts';
import {
  accessRefused,
  allowanceUsedUp,
  blockedForNow,
  githubUnavailable,
  repositoryMoved,
  tokenRejected,
  unexpectedStatus,
} from './github-errors.ts';
import type { GitHubError } from './github-errors.ts';

export interface RequestAllowance {
  remaining: number;
  resetAt: Date | null;
}

// A header that should hold a whole number, or null when it is absent or anything else.
function readWholeNumber(headers: Headers, name: string): number | null {
  const text = headers.get(name);
  return text !== null && /^\d{1,11}$/.test(text) ? Number(text) : null;
}

function readResetTime(headers: Headers): Date | null {
  const secondsSince1970 = readWholeNumber(headers, 'x-ratelimit-reset');
  return secondsSince1970 === null ? null : new Date(secondsSince1970 * 1_000);
}

// Null when the reply does not say.
export function readAllowance(headers: Headers): RequestAllowance | null {
  const remaining = readWholeNumber(headers, 'x-ratelimit-remaining');
  return remaining === null ? null : { remaining, resetAt: readResetTime(headers) };
}

export interface RequestContext {
  repository: RepositoryName;
  hasToken: boolean;
  // What a 404 means for this request, and for a commit also a 422.
  notFound: GitHubError;
  // The beginning of a 403's body, if any. It only chooses between our own sentences.
  bodyText?: string;
}

// The refusal for a reply whose status is not 200.
export function refusalForStatus(response: Response, context: RequestContext): GitHubError {
  const { status } = response;
  if (status >= 300 && status < 400) return repositoryMoved(context.repository);
  if (status === 401) return tokenRejected();
  if (status === 404) return context.notFound;
  // For the check runs of a commit it does not have, GitHub answers 422, not 404.
  if (status === 422 && context.notFound.code === 'commit_not_found') return context.notFound;
  if (status === 403 || status === 429) return limitRefusal(response, context);
  if (status >= 500) return githubUnavailable(status);
  return unexpectedStatus(status);
}

// GitHub's words for its short block, now and in earlier years.
const SHORT_BLOCK_MESSAGE = /secondary rate limit|abuse detection/i;

function saysShortBlock(bodyText: string): boolean {
  try {
    const body: unknown = JSON.parse(bodyText);
    const message = typeof body === 'object' && body !== null && 'message' in body ? body.message : null;
    return typeof message === 'string' && SHORT_BLOCK_MESSAGE.test(message);
  } catch {
    return false;
  }
}

// GitHub uses 403 and 429 for both of its limits, the hourly allowance and a short block for
// asking too fast ("secondary rate limit"), and 403 also for a missing permission. A
// Retry-After header comes only with the short block, so it is looked at first. The short
// block can also come without any header that tells; then its message does.
function limitRefusal({ status, headers }: Response, { hasToken, bodyText = '' }: RequestContext): GitHubError {
  if (headers.has('retry-after')) {
    return blockedForNow(readWholeNumber(headers, 'retry-after'));
  }
  const allowance = readAllowance(headers);
  if (allowance?.remaining === 0) {
    return allowanceUsedUp(allowance.resetAt, hasToken);
  }
  if (status === 429 || saysShortBlock(bodyText)) {
    return blockedForNow(null);
  }
  return accessRefused(hasToken);
}
