import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGitHubClient } from './github-client.ts';
import { readReachedDefaultBranch } from './read-reach.ts';
import { createFakeGitHub } from './testing/fake-github.ts';
import type { FakeReply } from './testing/fake-github.ts';
import { MERGE_COMMIT } from './testing/sample-replies.ts';

const elsewhere = { state: 'merged', base_branch: 'feature/part-1', merge_commit: MERGE_COMMIT } as const;

async function reach(reply: FakeReply, change: { state?: 'merged' | 'open'; base_branch?: string; merge_commit?: string | null } = {}) {
  const github = createFakeGitHub(() => reply);
  const client = createGitHubClient({ repository: { owner: 'example-org', name: 'example-repo' }, fetch: github.fetch, token: null });
  const reached = await readReachedDefaultBranch(client, { ...elsewhere, ...change }, 'release/main');
  return { reached, paths: github.requests.map((request) => request.path) };
}

test('a change merged into the default branch has reached it, without asking', async () => {
  assert.deepEqual(await reach({}, { base_branch: 'release/main' }), { reached: true, paths: [] });
});

test('a pull request that was not merged is not asked about', async () => {
  assert.deepEqual(await reach({}, { state: 'open' }), { reached: null, paths: [] });
});

test('for another branch, asks whether the default branch contains the merge commit', async () => {
  for (const [status, expected] of [['ahead', true], ['identical', true], ['behind', false], ['diverged', false]] as const) {
    const { reached, paths } = await reach({ json: { status, files: [] } });
    assert.equal(reached, expected, status);
    assert.deepEqual(paths, [`/compare/${MERGE_COMMIT}...release/main?per_page=1`]);
  }
});

test('it is not known when GitHub names no merge commit, or its answer cannot be used', async () => {
  assert.deepEqual(await reach({}, { merge_commit: null }), { reached: null, paths: [] });
  const tooLarge = { body: ' '.repeat(5_000_001) };
  for (const reply of [tooLarge, { status: 404 }, { status: 403 }, { status: 502 }, { status: 422 }, { json: { status: 'sideways' } }, { body: '<html>' }]) {
    assert.equal((await reach(reply)).reached, null);
  }
});

test('a used-up allowance or a rejected token still ends the collection', async () => {
  await assert.rejects(reach({ status: 403, headers: { 'x-ratelimit-remaining': '0' } }), { code: 'allowance_used_up' });
  await assert.rejects(reach({ status: 401 }), { code: 'token_rejected' });
});
