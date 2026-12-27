// Sends one GET request at a time to GitHub's REST interface and turns every kind of failure
// into a GitHubError. It knows nothing about pull requests.
//
// Where a request goes is decided here alone: a fixed host, a repository name checked against
// GitHub's allowed characters, and a path the caller builds from numbers and commit ids. An
// address found in a reply or a header is never requested, and no redirect is followed.
import { OwnerNameSchema, RepositoryNameSchema } from '../../../../packages/contracts/src/repository-evidence.ts';
import type { RepositoryName } from '../../../../packages/contracts/src/repository-evidence.ts';
import { GitHubError, allowanceTooSmall, networkError, repositoryNotFound, requestTimedOut, tookTooLong, unexpectedReply } from './github-errors.ts';
import { readBoundedText } from './read-body.ts';
import { readAllowance, refusalForStatus } from './reply-status.ts';
import type { RequestAllowance } from './reply-status.ts';

const API_BASE = 'https://api.github.com';
const MAX_REPLY_BYTES = 5_000_000;
// Far more than GitHub's one-sentence refusals.
const MAX_REFUSAL_BYTES = 20_000;

export interface GitHubTimeLimits {
  requestTimeoutMs: number;
  // For every request of this client together, counted from its creation.
  totalTimeMs: number;
}

const DEFAULT_LIMITS: GitHubTimeLimits = { requestTimeoutMs: 20_000, totalTimeMs: 300_000 };

export interface GitHubClientOptions {
  repository: RepositoryName;
  fetch: typeof fetch;
  token: string | null;
  // Shorter in tests.
  limits?: GitHubTimeLimits;
}

export interface GitHubClient {
  repository: RepositoryName;
  // `path` follows /repos/<owner>/<name>. `notFound` is what a 404 means there; by default
  // that the repository does not exist. A longer reply than `maxBytes` is refused.
  get(path: string, notFound?: GitHubError, maxBytes?: number): Promise<unknown>;
  requestCount(): number;
  // Says that up to `count` more requests are coming, on top of those planned before and not
  // sent yet. Throws when GitHub's last reply said that fewer than all of these are left.
  planRequests(count: number): void;
  // Ends the requests in flight and refuses later ones: used once a collection has failed.
  stop(): void;
}

// Only a 403 needs its text to be understood; any other body is not read. A text that is too
// long or breaks off counts as none, because the status alone is already a refusal.
async function readRefusalText(response: Response): Promise<string> {
  if (response.status !== 403) {
    response.body?.cancel().catch(() => {});
    return '';
  }
  try {
    return await readBoundedText(response, MAX_REFUSAL_BYTES);
  } catch {
    return '';
  }
}

export function createGitHubClient(options: GitHubClientOptions): GitHubClient {
  const owner = OwnerNameSchema.parse(options.repository.owner);
  const name = RepositoryNameSchema.parse(options.repository.name);
  const repository = { owner, name };
  const sendRequest = options.fetch;
  const hasToken = options.token !== null;
  const limits = options.limits ?? DEFAULT_LIMITS;
  const deadline = performance.now() + limits.totalTimeMs;

  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'briefrender',
  };
  if (options.token !== null) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  const inFlight = new Set<AbortController>();
  let stopped = false;
  let requestCount = 0;
  // What GitHub's latest reply said is left; null until a reply has said so.
  let allowance: RequestAllowance | null = null;
  let plannedCount = 0;

  async function fetchText(url: string, signal: AbortSignal, notFound: GitHubError, maxBytes: number): Promise<string> {
    const response = await sendRequest(url, { method: 'GET', headers, redirect: 'manual', signal });
    allowance = readAllowance(response.headers) ?? allowance;
    plannedCount = Math.max(0, plannedCount - 1);
    if (response.status !== 200) {
      const bodyText = await readRefusalText(response);
      throw refusalForStatus(response, { repository, hasToken, notFound, bodyText });
    }
    return readBoundedText(response, maxBytes);
  }

  // Runs one request under its time limit. The race makes the limit hold even while waiting
  // for something that ignores the abort signal.
  async function fetchTextInTime(url: string, notFound: GitHubError, maxBytes: number): Promise<string> {
    const timeLeftMs = deadline - performance.now();
    if (timeLeftMs <= 0) {
      throw tookTooLong(limits.totalTimeMs);
    }
    const isLastStretch = timeLeftMs < limits.requestTimeoutMs;
    const timeoutError = isLastStretch ? tookTooLong(limits.totalTimeMs) : requestTimedOut(limits.requestTimeoutMs);

    const controller = new AbortController();
    const aborted = new Promise<never>((_resolve, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
    });
    const timer = setTimeout(() => controller.abort(timeoutError), Math.min(timeLeftMs, limits.requestTimeoutMs));
    inFlight.add(controller);
    requestCount += 1;
    try {
      return await Promise.race([fetchText(url, controller.signal, notFound, maxBytes), aborted]);
    } catch (error) {
      if (controller.signal.aborted) throw controller.signal.reason;
      if (error instanceof GitHubError) throw error;
      // Whatever fetch threw is not shown: its message can hold request details.
      throw networkError();
    } finally {
      clearTimeout(timer);
      inFlight.delete(controller);
    }
  }

  return {
    repository,

    async get(path, notFound = repositoryNotFound(repository, hasToken), maxBytes = MAX_REPLY_BYTES) {
      if (stopped) {
        throw networkError();
      }
      const text = await fetchTextInTime(`${API_BASE}/repos/${owner}/${name}${path}`, notFound, maxBytes);
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw unexpectedReply(`${owner}/${name}`, 'it is not valid JSON');
      }
    },

    requestCount: () => requestCount,

    planRequests(count) {
      plannedCount += count;
      if (allowance !== null && allowance.remaining < plannedCount) {
        throw allowanceTooSmall(plannedCount, allowance.remaining, allowance.resetAt, hasToken);
      }
    },

    stop() {
      stopped = true;
      // Nobody is shown this error: the one that made the collection fail came first.
      for (const controller of inFlight) {
        controller.abort(networkError());
      }
    },
  };
}
