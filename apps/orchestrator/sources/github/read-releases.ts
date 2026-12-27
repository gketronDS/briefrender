// Is a merged change out yet? Being merged is not enough: a change can wait for the next
// release. Only GitHub's published releases are looked at. Its deployment records are not: any
// workflow job that names an environment makes one, so they do not show that customers got it.
import { z } from 'zod';
import { BoundedTextSchema, MAX_RELEASES, TimestampSchema } from '../../../../packages/contracts/src/repository-evidence.ts';
import type { ChangeRelease, Release } from '../../../../packages/contracts/src/repository-evidence.ts';
import type { GitHubClient } from './github-client.ts';
import { parseReply } from './parse-reply.ts';
import type { PullRequestFacts } from './read-pull-request.ts';
import { containsCommit } from './read-reach.ts';

// Release notes come with the list and can be long. They are dropped as soon as it is read.
const MAX_PAGE_BYTES = 50_000_000;
// Usually the first release after the merge contains the change. The next ones are asked about
// because that first one can be a repair of an older version.
const MAX_RELEASES_ASKED = 3;

const ReleaseReplySchema = z.object({
  // Half of a character pair is not proper text and cannot go into an address.
  tag_name: BoundedTextSchema.regex(/^\P{Surrogate}+$/u),
  name: BoundedTextSchema.nullable(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  published_at: TimestampSchema.nullable(),
});
const ReleasePageSchema = z.array(ReleaseReplySchema).max(MAX_RELEASES);

export interface ReleasePage {
  releases: Release[];
  // False when the page was full, so that there can be more.
  complete: boolean;
}

// The newest published releases, one page of them.
export async function readReleases(client: GitHubClient): Promise<ReleasePage> {
  const raw = await client.get(`/releases?per_page=${MAX_RELEASES}`, undefined, MAX_PAGE_BYTES);
  const releases: Release[] = [];
  const replies = parseReply(ReleasePageSchema, raw, 'the releases');
  for (const { tag_name: tag, name, draft, prerelease, published_at } of replies) {
    if (!draft && published_at !== null) {
      releases.push({ tag, name, published_at, prerelease });
    }
  }
  return { releases, complete: replies.length < MAX_RELEASES };
}

function publishedTime(release: Release): number {
  return Date.parse(release.published_at);
}

// `page` is null when the releases could not be read.
export async function findRelease(
  client: GitHubClient,
  facts: Pick<PullRequestFacts, 'merged_at' | 'merge_commit' | 'head_commit'>,
  page: ReleasePage | null,
): Promise<ChangeRelease> {
  const releases = page?.releases ?? [];
  const finalReleases = releases.filter((release) => !release.prerelease);
  if (facts.merged_at === null || facts.merge_commit === null || finalReleases.length === 0) {
    return { state: 'unknown' };
  }
  const mergedTime = Date.parse(facts.merged_at);
  const publishedLater = finalReleases
    .filter((release) => publishedTime(release) >= mergedTime)
    .toSorted((first, second) => publishedTime(first) - publishedTime(second));

  // GitHub lists the newest first, so one from before the merge shows that the page reaches back to it.
  const reachesMerge = page?.complete === true || releases.some((release) => publishedTime(release) < mergedTime);
  // A pull request whose own commit was pushed to the branch is closed afterwards, so a release from
  // before its merge time can hold it.
  const wasPushedBefore = facts.merge_commit === facts.head_commit;
  let allAnswered = reachesMerge && !wasPushedBefore && publishedLater.length <= MAX_RELEASES_ASKED;
  for (const { tag } of publishedLater.slice(0, MAX_RELEASES_ASKED)) {
    // With its full name a tag is not mistaken for a branch, and encoded it cannot change the address.
    const isInRelease = await containsCommit(client, encodeURIComponent(`refs/tags/${tag}`), facts.merge_commit);
    if (isInRelease === true) {
      return { state: 'released', tag };
    }
    allAnswered &&= isInRelease !== null;
  }
  return { state: allAnswered ? 'not_released' : 'unknown' };
}
