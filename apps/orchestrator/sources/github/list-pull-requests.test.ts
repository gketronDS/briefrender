import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGitHubClient } from './github-client.ts';
import { listPullRequests } from './list-pull-requests.ts';
import type { ListSelection } from './list-pull-requests.ts';
import { createFakeGitHub } from './testing/fake-github.ts';
import { CLOSED_UNMERGED, OPEN, pullRequestReply } from './testing/sample-replies.ts';

const NEWEST: ListSelection = { kind: 'newest', count: 30 };
const MARCH = { kind: 'window', since: '2026-03-01T00:00:00.000Z', until: '2026-03-31T23:59:59.999Z' } as const;

// Answers page N with pages[N - 1], and with an empty list after the last one.
async function list(pages: unknown[][], selection: ListSelection) {
  const github = createFakeGitHub((path) => {
    const page = Number(new URLSearchParams(path.split('?')[1]).get('page'));
    // A Link header that leads elsewhere, which must be ignored.
    return { json: pages[page - 1] ?? [], headers: { link: '<https://example.com/next>; rel="next"' } };
  });
  const client = createGitHubClient({ repository: { owner: 'example-org', name: 'example-repo' }, fetch: github.fetch, token: null });
  const paths = () => github.requests.map((request) => request.path);
  try {
    const { pullRequests, complete } = await listPullRequests(client, selection);
    return { numbers: pullRequests.map((facts) => facts.number), complete, paths: paths(), code: null };
  } catch (error) {
    return { numbers: [], complete: null, paths: paths(), code: (error as { code: string }).code };
  }
}

function pageOf(firstNumber: number, count: number, changes: Record<string, unknown> = {}): unknown[] {
  return Array.from({ length: count }, (_, index) => pullRequestReply(firstNumber + index, changes));
}

const pagePath = (page: number) => `/pulls?state=all&sort=updated&direction=desc&per_page=100&page=${page}`;

test('takes the 30 most recently updated, says there are more, and asks for no more pages', async () => {
  const listed = await list([pageOf(1, 100), pageOf(101, 100)], NEWEST);
  assert.equal(listed.complete, false);
  assert.deepEqual(listed.numbers, Array.from({ length: 30 }, (_, index) => index + 1));
  assert.deepEqual(listed.paths, [pagePath(1)]);
});

test('reads pages until an empty one, and keeps a pull request that appears twice once', async () => {
  const listed = await list([pageOf(1, 3), pageOf(3, 3)], NEWEST);
  assert.equal(listed.complete, true);
  assert.deepEqual(listed.numbers, [1, 2, 3, 4, 5]);
  assert.deepEqual(listed.paths, [pagePath(1), pagePath(2), pagePath(3)]);
});

test('the newest 30 of exactly 30 are complete, and of 31 are not', async () => {
  assert.equal((await list([pageOf(1, 30)], NEWEST)).complete, true);
  assert.equal((await list([pageOf(1, 30), pageOf(1, 30)], NEWEST)).complete, true);
  const thirtyOne = await list([pageOf(1, 30), pageOf(31, 1)], NEWEST);
  assert.deepEqual([thirtyOne.complete, thirtyOne.numbers.length], [false, 30]);
});

test('each state is placed in the window by its own time', async () => {
  const february = '2026-02-10T00:00:00Z';
  const march = '2026-03-31T23:59:59Z';
  const april = '2026-04-01T00:00:00Z';
  const page = [
    pullRequestReply(1, { merged_at: march, updated_at: april }),
    pullRequestReply(2, { merged_at: february, updated_at: march }),
    pullRequestReply(3, { ...OPEN, updated_at: march }),
    pullRequestReply(4, { ...OPEN, updated_at: april }),
    pullRequestReply(5, { ...CLOSED_UNMERGED, closed_at: march, updated_at: april }),
    pullRequestReply(6, { ...CLOSED_UNMERGED, closed_at: february, updated_at: march }),
    pullRequestReply(7, { merged_at: MARCH.since }),
  ];
  assert.deepEqual((await list([page], MARCH)).numbers, [1, 3, 5, 7]);
});

test('stops once a whole page is older than the window, not at the first older one', async () => {
  const old = { updated_at: '2026-02-01T00:00:00Z', merged_at: '2026-02-01T00:00:00Z' };
  const mixedPage = [pullRequestReply(1), pullRequestReply(2, old)];
  const listed = await list([mixedPage, pageOf(3, 2, old), pageOf(5, 2)], MARCH);
  assert.deepEqual(listed.numbers, [1]);
  assert.equal(listed.paths.length, 2);
});

test('refuses more than 300 pull requests, and a window past the tenth page', async () => {
  const hundreds = Array.from({ length: 4 }, (_, index) => pageOf(index * 100 + 1, 100));
  assert.equal((await list(hundreds, MARCH)).code, 'too_many_pull_requests');
  assert.equal((await list(hundreds.slice(0, 3), MARCH)).numbers.length, 300);

  const newer = { merged_at: '2026-05-01T00:00:00Z', updated_at: '2026-05-01T00:00:00Z' };
  const tenPages = Array.from({ length: 11 }, (_, index) => pageOf(index * 100 + 1, 100, newer));
  const listed = await list(tenPages, MARCH);
  assert.equal(listed.code, 'too_many_pages');
  assert.equal(listed.paths.length, 10);
});
