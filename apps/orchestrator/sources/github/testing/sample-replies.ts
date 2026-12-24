// Replies in the shape of GitHub's REST interface, about a made-up repository.
export const HEAD_COMMIT = 'a'.repeat(40);
export const MERGE_COMMIT = 'b'.repeat(40);

const MERGED_AT = '2026-03-12T10:00:00Z';

// A merged pull request as the list returns it. The fields this code must not use are here
// too: the description, and addresses that lead somewhere else.
export function pullRequestReply(number: number, changes: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    number,
    title: `Change ${number}`,
    body: 'A long description written by someone else.',
    url: 'https://example.com/elsewhere',
    html_url: 'https://example.com/elsewhere',
    state: 'closed',
    draft: false,
    created_at: '2026-03-10T09:00:00Z',
    updated_at: MERGED_AT,
    closed_at: MERGED_AT,
    merged_at: MERGED_AT,
    merge_commit_sha: MERGE_COMMIT,
    user: { login: 'example-author' },
    labels: [{ name: 'ci' }],
    base: { ref: 'main' },
    head: { sha: HEAD_COMMIT },
    ...changes,
  };
}

export const OPEN = { state: 'open', merged_at: null, closed_at: null };
export const CLOSED_UNMERGED = { state: 'closed', merged_at: null };
