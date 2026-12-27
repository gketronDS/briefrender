import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGitHubClient } from './github-client.ts';
import { findRelease, readReleases } from './read-releases.ts';
import { createFakeGitHub } from './testing/fake-github.ts';
import type { FakeAnswer } from './testing/fake-github.ts';
import { HEAD_COMMIT, MERGE_COMMIT } from './testing/sample-replies.ts';

const merged = { merged_at: '2026-03-12T10:00:00Z', merge_commit: MERGE_COMMIT, head_commit: HEAD_COMMIT };
const release = (tag: string, day: string, prerelease = false) => ({ tag, name: null, published_at: `2026-03-${day}T10:00:00Z`, prerelease });

function clientFor(answer: FakeAnswer) {
  const github = createFakeGitHub(answer);
  const client = createGitHubClient({ repository: { owner: 'example-org', name: 'example-repo' }, fetch: github.fetch, token: null });
  return { client, paths: () => github.requests.map((request) => request.path) };
}

// Finds the release of the merged change when only the tags in `containing` hold its commit.
async function find(releases: ReturnType<typeof release>[] | null, containing: string[] = [], facts: Parameters<typeof findRelease>[1] = merged, complete = true) {
  const { client, paths } = clientFor((path) => {
    const tag = decodeURIComponent(path.split('...')[1]?.split('?')[0] ?? '').replace('refs/tags/', '');
    return { json: { status: containing.includes(tag) ? 'ahead' : 'diverged' } };
  });
  const page = releases === null ? null : { releases, complete };
  return { found: await findRelease(client, facts, page), paths: paths() };
}

test('keeps the published releases and drops drafts and the notes', async () => {
  const reply = { tag_name: 'v1.0', name: 'One', draft: false, prerelease: false, published_at: '2026-03-13T10:00:00Z', body: 'Long notes' };
  const { client, paths } = clientFor(() => ({ json: [{ ...reply, tag_name: 'v1.1', draft: true, published_at: null }, { ...reply, tag_name: 'v1.2', draft: true }, reply] }));
  const kept = { tag: 'v1.0', name: 'One', published_at: '2026-03-13T10:00:00Z', prerelease: false };
  assert.deepEqual(await readReleases(client), { releases: [kept], complete: true });
  assert.deepEqual(paths(), ['/releases?per_page=100']);
});

test('names the first release after the merge that contains the change', async () => {
  const releases = [release('v3', '20'), release('v2', '15'), release('v1', '10')];
  const { found, paths } = await find(releases, ['v1', 'v2', 'v3']);
  assert.deepEqual(found, { state: 'released', tag: 'v2' });
  assert.deepEqual(paths, [`/compare/${MERGE_COMMIT}...refs%2Ftags%2Fv2?per_page=1`]);
});

test('a later release that does not contain the change is passed over', async () => {
  assert.deepEqual((await find([release('v1.0.1', '13'), release('v2', '15')], ['v2'])).found, { state: 'released', tag: 'v2' });
});

test('a tag with a slash or an at sign cannot change the address', async () => {
  const { found, paths } = await find([release('@scope/part@1.2', '15')], ['@scope/part@1.2']);
  assert.deepEqual(found, { state: 'released', tag: '@scope/part@1.2' });
  assert.deepEqual(paths, [`/compare/${MERGE_COMMIT}...refs%2Ftags%2F%40scope%2Fpart%401.2?per_page=1`]);
});

test('is not released when every release is older, or none contains the change', async () => {
  assert.deepEqual(await find([release('v1', '10')]), { found: { state: 'not_released' }, paths: [] });
  assert.deepEqual((await find([release('v2', '15')])).found, { state: 'not_released' });
});

test('a change that reached the branch before its pull request closed may be in an older release', async () => {
  const pushed = { ...merged, head_commit: MERGE_COMMIT };
  assert.deepEqual((await find([release('v1', '10')], ['v1'], pushed)).found, { state: 'unknown' });
  assert.deepEqual((await find([release('v2', '15')], ['v2'], pushed)).found, { state: 'released', tag: 'v2' });
});

test('a prerelease does not count as a release', async () => {
  assert.deepEqual((await find([release('v2-beta', '15', true), release('v1', '10')], ['v2-beta'])).found, { state: 'not_released' });
});

test('is not known without releases, without a merge commit, or when more releases were left unasked', async () => {
  const many = ['13', '14', '15', '16'].map((day) => release(`v${day}`, day));
  assert.deepEqual((await find(null)).found, { state: 'unknown' });
  assert.deepEqual((await find([])).found, { state: 'unknown' });
  assert.deepEqual((await find([release('v2-beta', '15', true)], ['v2-beta'])).found, { state: 'unknown' });
  assert.deepEqual((await find(many, many.map(({ tag }) => tag), { ...merged, merge_commit: null })).found, { state: 'unknown' });
  const { found, paths } = await find(many, ['v16']);
  assert.deepEqual([found, paths.length], [{ state: 'unknown' }, 3]);
});

test('a full page that does not reach back to the merge leaves the answer open', async () => {
  assert.deepEqual((await find([release('v1.0.1', '15')], [], merged, false)).found, { state: 'unknown' });
  assert.deepEqual((await find([release('v1.0.1', '15'), release('v1', '10')], [], merged, false)).found, { state: 'not_released' });
});

test('a full page is not complete', async () => {
  const reply = { tag_name: 'v1', name: null, draft: false, prerelease: false, published_at: '2026-03-13T10:00:00Z' };
  const { client } = clientFor(() => ({ json: Array.from({ length: 100 }, () => reply) }));
  assert.equal((await readReleases(client)).complete, false);
});

test('a release published at the moment of the merge is looked at', async () => {
  assert.deepEqual((await find([release('v2', '12')], ['v2'])).found, { state: 'released', tag: 'v2' });
});

test('refuses a tag that is not proper text, with an error the collection survives', async () => {
  const { client } = clientFor(() => ({ body: '[{"tag_name":"v\\ud800","name":null,"draft":false,"prerelease":false,"published_at":"2026-03-13T10:00:00Z"}]' }));
  await assert.rejects(readReleases(client), { code: 'unexpected_reply' });
});

test('reads release notes that are very long together', async () => {
  const reply = { tag_name: 'v1', name: null, draft: false, prerelease: false, published_at: '2026-03-13T10:00:00Z', body: 'x'.repeat(100_000) };
  const { client } = clientFor(() => ({ json: Array.from({ length: 60 }, () => reply) }));
  assert.equal((await readReleases(client)).releases.length, 60);
});

test('is not known when GitHub cannot compare', async () => {
  const { client } = clientFor(() => ({ status: 404 }));
  assert.deepEqual(await findRelease(client, merged, { releases: [release('v2', '15')], complete: true }), { state: 'unknown' });
});
