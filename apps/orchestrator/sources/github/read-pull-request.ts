// Turns GitHub's description of a pull request into the fields the evidence keeps. The
// description text (`body`) and every address in the reply are dropped here.
import { z } from 'zod';
import {
  BoundedTextSchema,
  CommitIdSchema,
  CountSchema,
  MAX_LABELS,
  PullRequestNumberSchema,
  TimestampSchema,
  pullRequestId,
  pullRequestUrl,
} from '../../../../packages/contracts/src/repository-evidence.ts';
import type { PullRequestEvidence, RepositoryName } from '../../../../packages/contracts/src/repository-evidence.ts';
import type { GitHubClient } from './github-client.ts';
import { pullRequestNotFound, unexpectedReply } from './github-errors.ts';
import { parseReply } from './parse-reply.ts';

export const PULL_REQUESTS_PER_PAGE = 100;

// z.object drops the fields it does not name.
const PullRequestReplySchema = z
  .object({
    number: PullRequestNumberSchema,
    title: BoundedTextSchema,
    state: z.enum(['open', 'closed']),
    draft: z.boolean().default(false),
    created_at: TimestampSchema,
    updated_at: TimestampSchema,
    closed_at: TimestampSchema.nullable(),
    merged_at: TimestampSchema.nullable(),
    merge_commit_sha: CommitIdSchema.nullable(),
    // Null when the author's account no longer exists.
    user: z.object({ login: BoundedTextSchema }).nullable(),
    labels: z.array(z.object({ name: BoundedTextSchema })).max(MAX_LABELS),
    base: z.object({ ref: BoundedTextSchema }),
    head: z.object({ sha: CommitIdSchema }),
  })
  .refine((reply) => reply.state === 'closed' || reply.merged_at === null, { path: ['state'] })
  .refine((reply) => reply.state === 'open' || reply.closed_at !== null, { path: ['closed_at'] });

const PullRequestPageSchema = z.array(PullRequestReplySchema).max(PULL_REQUESTS_PER_PAGE);
const SizesSchema = z.object({ changed_files: CountSchema, additions: CountSchema, deletions: CountSchema });

type PullRequestReply = z.output<typeof PullRequestReplySchema>;
export type PullRequestSizes = z.output<typeof SizesSchema>;

// GitHub has only 'open' and 'closed'; a closed pull request was merged if it has a merge time.
function stateOf(reply: PullRequestReply): PullRequestEvidence['state'] {
  if (reply.state === 'open') {
    return 'open';
  }
  return reply.merged_at === null ? 'closed_unmerged' : 'merged';
}

function toFacts(reply: PullRequestReply, repository: RepositoryName) {
  const state = stateOf(reply);
  return {
    id: pullRequestId(repository, reply.number),
    number: reply.number,
    title: reply.title,
    // Built, not copied: the reply's own address could lead anywhere.
    url: pullRequestUrl(repository, reply.number),
    state,
    draft: reply.draft,
    created_at: reply.created_at,
    updated_at: reply.updated_at,
    merged_at: reply.merged_at,
    closed_at: reply.closed_at,
    base_branch: reply.base.ref,
    head_commit: reply.head.sha,
    // For a pull request that was not merged, GitHub names the commit of a trial merge, which
    // is on no branch. Kept only when it is the real one.
    merge_commit: state === 'merged' ? reply.merge_commit_sha : null,
    author_login: reply.user?.login ?? null,
    labels: reply.labels.map((label) => label.name),
  };
}

// Everything the evidence keeps about a pull request except its checks.
export type PullRequestFacts = ReturnType<typeof toFacts> & Partial<PullRequestSizes>;

export function parsePullRequestPage(raw: unknown, repository: RepositoryName): PullRequestFacts[] {
  const replies = parseReply(PullRequestPageSchema, raw, 'the pull requests');
  return replies.map((reply) => toFacts(reply, repository));
}

// One pull request by its number. Only this request reports the sizes.
export async function readPullRequest(client: GitHubClient, number: number): Promise<PullRequestFacts & PullRequestSizes> {
  const what = `pull request ${number}`;
  const raw = await client.get(`/pulls/${number}`, pullRequestNotFound(client.repository, number));
  const reply = parseReply(PullRequestReplySchema, raw, what);
  const sizes = parseReply(SizesSchema, raw, what);
  if (reply.number !== number) {
    throw unexpectedReply(what, 'it is about another pull request');
  }
  return { ...toFacts(reply, client.repository), ...sizes };
}
