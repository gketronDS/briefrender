// Has a merged change reached the repository's default branch? Being merged is not enough: a
// pull request can be merged into another feature branch that never gets there.
import { z } from 'zod';
import { CommitIdSchema } from '../../../../packages/contracts/src/repository-evidence.ts';
import type { GitHubClient } from './github-client.ts';
import { commitNotFound, isAboutOneQuestion } from './github-errors.ts';
import { parseReply } from './parse-reply.ts';
import type { PullRequestFacts } from './read-pull-request.ts';

// A branch or a tag seen from a commit. 'ahead' or 'identical' means that it contains the commit.
const ComparisonSchema = z.object({ status: z.enum(['ahead', 'identical', 'behind', 'diverged']) });

// Does a branch or a tag contain a commit? Null when GitHub cannot say. `reference` goes into
// the path, so the caller makes sure that it can.
export async function containsCommit(client: GitHubClient, reference: string, commit: string): Promise<boolean | null> {
  const checkedCommit = CommitIdSchema.parse(commit);
  const path = `/compare/${checkedCommit}...${reference}?per_page=1`;
  try {
    const raw = await client.get(path, commitNotFound(client.repository, checkedCommit));
    const { status } = parseReply(ComparisonSchema, raw, 'a comparison');
    return status === 'ahead' || status === 'identical';
  } catch (error) {
    if (isAboutOneQuestion(error)) {
      return null;
    }
    throw error;
  }
}

// Null means not known, and for a pull request that was not merged that there is nothing to
// ask. `defaultBranch` must already have passed BranchNameSchema: it goes into the path.
export async function readReachedDefaultBranch(
  client: GitHubClient,
  facts: Pick<PullRequestFacts, 'state' | 'base_branch' | 'merge_commit'>,
  defaultBranch: string,
): Promise<boolean | null> {
  if (facts.state !== 'merged') {
    return null;
  }
  if (facts.base_branch === defaultBranch) {
    return true;
  }
  if (facts.merge_commit === null) {
    return null;
  }
  return containsCommit(client, defaultBranch, facts.merge_commit);
}
