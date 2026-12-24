// Sends one GET request at a time to GitHub's REST interface and turns every kind of failure
// into a GitHubError. It knows nothing about pull requests.
//
// Where a request goes is decided here alone: a fixed host, a repository name checked against
// GitHub's allowed characters, and a path the caller builds from numbers and commit ids. An
// address found in a reply or a header is never requested, and no redirect is followed.
import { OwnerNameSchema, RepositoryNameSchema } from '../../../../packages/contracts/src/repository-evidence.ts';
import type { RepositoryName } from '../../../../packages/contracts/src/repository-evidence.ts';
import { GitHubError, networkError, repositoryNotFound, requestTimedOut, tookTooLong, unexpectedReply } from './github-errors.ts';
import { readBoundedText } from './read-body.ts';
import { refusalForStatus } from './reply-status.ts';

const API_BASE = 'https://api.github.com';
const MAX_REPLY_BYTES = 5_000_000;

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
  // that the repository does not exist.
  get(path: string, notFound?: GitHubError): Promise<unknown>;
  requestCount(): number;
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

  let requestCount = 0;

  async function fetchText(url: string, signal: AbortSignal, notFound: GitHubError): Promise<string> {
    const response = await sendRequest(url, { method: 'GET', headers, redirect: 'manual', signal });
    if (response.status !== 200) {
      response.body?.cancel().catch(() => {});
      throw refusalForStatus(response, { repository, hasToken, notFound });
    }
    return readBoundedText(response, MAX_REPLY_BYTES);
  }

  // Runs one request under its time limit. The race makes the limit hold even while waiting
  // for something that ignores the abort signal.
  async function fetchTextInTime(url: string, notFound: GitHubError): Promise<string> {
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
    requestCount += 1;
    try {
      return await Promise.race([fetchText(url, controller.signal, notFound), aborted]);
    } catch (error) {
      if (controller.signal.aborted) throw controller.signal.reason;
      if (error instanceof GitHubError) throw error;
      // Whatever fetch threw is not shown: its message can hold request details.
      throw networkError();
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    repository,

    async get(path, notFound = repositoryNotFound(repository, hasToken)) {
      const text = await fetchTextInTime(`${API_BASE}/repos/${owner}/${name}${path}`, notFound);
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw unexpectedReply(`${owner}/${name}`, 'it is not valid JSON');
      }
    },

    requestCount: () => requestCount,
  };
}
