// Reads what a reply's status and headers say, before anyone looks at its body: whether the
// request was refused and why, and how many more requests GitHub allows.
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
}

// The refusal for a reply whose status is not 200.
export function refusalForStatus(response: Response, context: RequestContext): GitHubError {
  const { status } = response;
  if (status >= 300 && status < 400) return repositoryMoved(context.repository);
  if (status === 401) return tokenRejected();
  if (status === 404) return context.notFound;
  // For the check runs of a commit it does not have, GitHub answers 422, not 404.
  if (status === 422 && context.notFound.code === 'commit_not_found') return context.notFound;
  if (status === 403 || status === 429) return limitRefusal(response, context.hasToken);
  if (status >= 500) return githubUnavailable(status);
  return unexpectedStatus(status);
}

// GitHub uses 403 and 429 for both of its limits, and 403 also for a missing permission; the
// headers tell them apart.
function limitRefusal({ status, headers }: Response, hasToken: boolean): GitHubError {
  const allowance = readAllowance(headers);
  if (allowance?.remaining === 0) {
    return allowanceUsedUp(allowance.resetAt, hasToken);
  }
  if (status === 429 || headers.has('retry-after')) {
    return blockedForNow(readWholeNumber(headers, 'retry-after'));
  }
  return accessRefused(hasToken);
}
