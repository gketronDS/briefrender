// Collects the evidence about one repository: which pull requests, then the checks (and, when
// asked for, the sizes) of each, then what became of the merged ones, and last the whole document,
// checked against its contract.
import { z } from 'zod';
import {
  BoundedTextSchema,
  BranchNameSchema,
  REPOSITORY_EVIDENCE_SCHEMA_VERSION,
  RepositoryEvidenceSchema,
  pullRequestId,
  pullRequestUrl,
} from '../../../../packages/contracts/src/repository-evidence.ts';
import type { Checks, RepositoryEvidence, RepositoryName } from '../../../../packages/contracts/src/repository-evidence.ts';
import { createEvidenceBudget } from './evidence-budget.ts';
import type { EvidenceBudget } from './evidence-budget.ts';
import type { GitHubClient } from './github-client.ts';
import { defaultBranchUnusable, isRequestLimit, unexpectedReply } from './github-errors.ts';
import { listPullRequests } from './list-pull-requests.ts';
import type { ListSelection } from './list-pull-requests.ts';
import { mapWithLimit } from './map-with-limit.ts';
import { parseReply } from './parse-reply.ts';
import { addAfterMerge } from './read-after-merge.ts';
import { readChecks } from './read-checks.ts';
import { readPullRequest } from './read-pull-request.ts';
import type { PullRequestFacts } from './read-pull-request.ts';
import { readReachedDefaultBranch } from './read-reach.ts';
import { leastRequestsForNumbers, leastRequestsForPullRequest } from './request-cost.ts';

// Each pull request is read with one request at a time, so this is also the number of
// requests in flight.
const PULL_REQUESTS_AT_ONCE = 4;
// How many are taken when neither dates nor numbers are given.
export const NEWEST_COUNT = 30;

export interface EvidenceRequest {
  selection: ListSelection | { kind: 'numbers'; numbers: number[] };
  // Read the size of every pull request. Named pull requests always have theirs: the request
  // that finds them reports it.
  sizes: boolean;
  now: () => Date;
}

type CollectedPullRequest = PullRequestFacts & { reached_default_branch: boolean | null; checks: Checks };

const RepositoryReplySchema = z.object({ full_name: z.string().max(200), default_branch: BoundedTextSchema });

// GitHub ignores upper and lower case in names. The evidence uses the name as GitHub writes
// it, so that the ids are the same however the name was typed.
async function readRepository(client: GitHubClient): Promise<RepositoryName & { default_branch: string }> {
  const reply = parseReply(RepositoryReplySchema, await client.get(''), 'the repository');
  const askedFor = `${client.repository.owner}/${client.repository.name}`;
  if (reply.full_name.toLowerCase() !== askedFor.toLowerCase()) {
    throw unexpectedReply('the repository', 'it is about another repository');
  }
  // Checked by itself, for a sentence of its own: it is a real name, only not one we can use.
  if (!BranchNameSchema.safeParse(reply.default_branch).success) {
    throw defaultBranchUnusable(client.repository);
  }
  const [owner = '', name = ''] = reply.full_name.split('/');
  return { owner, name, default_branch: reply.default_branch };
}

// Adds what takes further requests: where a merged change got to, and the checks.
async function readState(client: GitHubClient, facts: PullRequestFacts, defaultBranch: string, budget: EvidenceBudget): Promise<CollectedPullRequest> {
  const reached_default_branch = await readReachedDefaultBranch(client, facts, defaultBranch);
  const checks = await readChecks(client, facts);
  const collected = { ...facts, reached_default_branch, checks };
  budget.spend(collected);
  return collected;
}

interface PullRequestsRead {
  pullRequests: CollectedPullRequest[];
  // The numbers of those the request limit kept from being read.
  notRead: number[];
}

interface Collected extends PullRequestsRead {
  // False when the repository has more than the newest that were asked for.
  listComplete: boolean;
}

// Reads several pull requests at once. When GitHub's request limit is reached, those already
// read whole are kept, and the others are named. Any other failure ends the collection.
async function readEach<Item extends { number: number }>(
  client: GitHubClient,
  items: Item[],
  readOne: (item: Item) => Promise<CollectedPullRequest>,
): Promise<PullRequestsRead> {
  const notRead: number[] = [];
  const results = await mapWithLimit(items, PULL_REQUESTS_AT_ONCE, async (item) => {
    try {
      return await readOne(item);
    } catch (error) {
      if (!isRequestLimit(error)) throw error;
      notRead.push(item.number);
      return null;
    }
  });
  const pullRequests = results.filter((result) => result !== null);
  const limit = client.limitReached();
  if (limit !== null && pullRequests.length === 0) {
    // Nothing was read, so there is nothing to keep.
    throw limit;
  }
  return { pullRequests, notRead: notRead.toSorted((first, second) => first - second) };
}

async function collectListed(client: GitHubClient, defaultBranch: string, selection: ListSelection, withSizes: boolean): Promise<Collected> {
  const { pullRequests: listed, complete } = await listPullRequests(client, selection);
  const leastNeeded = listed.reduce((sum, facts) => sum + leastRequestsForPullRequest(facts, defaultBranch, withSizes), 0);
  client.requireAllowance(leastNeeded);

  const budget = createEvidenceBudget();
  const read = await readEach(client, listed, async (facts) => {
    const collected = await readState(client, facts, defaultBranch, budget);
    if (!withSizes) {
      return collected;
    }
    const { changed_files, additions, deletions } = await readPullRequest(client, facts.number);
    return { ...collected, changed_files, additions, deletions };
  });
  return { ...read, listComplete: complete };
}

async function collectNumbers(client: GitHubClient, defaultBranch: string, numbers: number[]): Promise<Collected> {
  client.requireAllowance(leastRequestsForNumbers(numbers.length));
  const budget = createEvidenceBudget();
  const named = numbers.map((number) => ({ number }));
  const read = await readEach(client, named, async ({ number }) => {
    const facts = await readPullRequest(client, number);
    return readState(client, facts, defaultBranch, budget);
  });
  return { ...read, listComplete: true };
}

// The request limit comes first: then even the pull requests that were chosen are not all there.
function whyIncomplete({ notRead, listComplete }: Collected): RepositoryEvidence['incomplete_reason'] {
  if (notRead.length > 0) {
    return 'request_limit';
  }
  return listComplete ? null : 'newest_limit';
}

export async function collectRepositoryEvidence(client: GitHubClient, request: EvidenceRequest): Promise<RepositoryEvidence> {
  // Taken before the first request: the evidence is at least as recent as it says.
  const collectedAt = request.now().toISOString();
  const { selection } = request;
  try {
    const { owner, name, default_branch } = await readRepository(client);
    const collected =
      selection.kind === 'numbers'
        ? await collectNumbers(client, default_branch, selection.numbers)
        : await collectListed(client, default_branch, selection, request.sizes);

    const incompleteReason = whyIncomplete(collected);
    const { pullRequests, releases } = await addAfterMerge(client, collected.pullRequests, default_branch, PULL_REQUESTS_AT_ONCE);
    const byNumber = pullRequests.toSorted((first, second) => first.number - second.number);
    const evidence = {
      schema_version: REPOSITORY_EVIDENCE_SCHEMA_VERSION,
      repository: { host: 'github.com', owner, name, default_branch },
      collected_at: collectedAt,
      selection: selection.kind === 'numbers' ? { kind: 'numbers', numbers: selection.numbers.toSorted((first, second) => first - second) } : selection,
      complete: incompleteReason === null,
      incomplete_reason: incompleteReason,
      ...(collected.notRead.length > 0 ? { not_read: collected.notRead } : {}),
      ...(releases === null ? {} : { releases }),
      pull_requests: byNumber.map((pullRequest) => ({
        // Built, not copied: the address in GitHub's reply could lead anywhere.
        id: pullRequestId({ owner, name }, pullRequest.number),
        url: pullRequestUrl({ owner, name }, pullRequest.number),
        ...pullRequest,
      })),
    };
    return parseReply(RepositoryEvidenceSchema, evidence, 'the repository');
  } finally {
    // After a failure the other pull requests may still have requests in flight.
    client.stop();
  }
}
