import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BranchNameSchema, MAX_PULL_REQUESTS, RepositoryEvidenceError, parseRepositoryEvidence, pullRequestId, pullRequestUrl } from './repository-evidence.ts';

const HEAD_COMMIT = 'a'.repeat(40);
const MERGE_COMMIT = 'b'.repeat(40);

function mergedPullRequest(number: number) {
  return {
    id: `github:example-org/example-repo#${number}`,
    number,
    title: 'Run the tests on every change',
    url: `https://github.com/example-org/example-repo/pull/${number}`,
    state: 'merged',
    draft: false,
    created_at: '2026-03-10T09:00:00Z',
    updated_at: '2026-03-12T10:00:00Z',
    merged_at: '2026-03-12T10:00:00Z' as string | null,
    closed_at: '2026-03-12T10:00:00Z' as string | null,
    base_branch: 'main',
    head_commit: HEAD_COMMIT,
    merge_commit: MERGE_COMMIT as string | null,
    reached_default_branch: true as boolean | null,
    author_login: 'example-author' as string | null,
    labels: ['ci'],
    changed_files: 2,
    additions: 10,
    deletions: 1,
    checks: {
      merge_commit: { commit: MERGE_COMMIT, summary: 'passed', runs: [{ name: 'test', outcome: 'success' }] },
      head_commit: { commit: HEAD_COMMIT, summary: 'none', runs: [] },
    },
  };
}

function evidenceWith(pullRequests: unknown[]) {
  return {
    schema_version: 1,
    repository: { host: 'github.com', owner: 'example-org', name: 'example-repo', default_branch: 'main' },
    collected_at: '2026-04-01T08:00:00.000Z',
    selection: { kind: 'window', since: '2026-03-01T00:00:00.000Z', until: null } as object,
    complete: true,
    incomplete_reason: null as string | null,
    pull_requests: pullRequests,
  };
}

test('reads an evidence file and writes it back unchanged, unknown fields included', () => {
  const raw = { ...evidenceWith([mergedPullRequest(3), { ...mergedPullRequest(12), future_field: [1] }]), another: 'field' };
  assert.deepEqual(JSON.parse(JSON.stringify(parseRepositoryEvidence(raw))), raw);
});

test('sizes, the author and the merge commit may be absent', () => {
  const { changed_files, additions, deletions, ...withoutSizes } = mergedPullRequest(3);
  const parsed = parseRepositoryEvidence(evidenceWith([{ ...withoutSizes, author_login: null, merge_commit: null, checks: { ...withoutSizes.checks, merge_commit: null } }]));
  assert.equal(parsed.pull_requests[0]?.additions, undefined);
  assert.equal(parsed.pull_requests[0]?.author_login, null);
});

test('builds the id and the address of a pull request', () => {
  assert.equal(pullRequestId({ owner: 'example-org', name: 'example-repo' }, 7), 'github:example-org/example-repo#7');
  assert.equal(pullRequestUrl({ owner: 'example-org', name: 'example-repo' }, 7), 'https://github.com/example-org/example-repo/pull/7');
});

function headChecks(changes: object) {
  return { ...mergedPullRequest(3).checks, head_commit: { commit: HEAD_COMMIT, summary: 'none', runs: [], ...changes } };
}

// Merged into another branch, where GitHub names no merge commit to compare.
const elsewhereWithoutCommit = { base_branch: 'feature/part-1', merge_commit: null, checks: { ...headChecks({}), merge_commit: null }, reached_default_branch: null };

const notMerged = { state: 'open', merged_at: null, closed_at: null, reached_default_branch: null, merge_commit: null, checks: { ...headChecks({}), merge_commit: null } };

test('keeps the release and the revert of a merged change', () => {
  const after = { release: { state: 'released', tag: 'v2' }, revert: { state: 'reverted', commit: MERGE_COMMIT, committed_at: '2026-03-14T10:00:00Z' } };
  const raw = { ...evidenceWith([{ ...mergedPullRequest(3), ...after }]), releases: [{ tag: 'v2', name: null, published_at: '2026-03-20T10:00:00Z', prerelease: false }] };
  assert.deepEqual(JSON.parse(JSON.stringify(parseRepositoryEvidence(raw))), raw);
  assert.equal(parseRepositoryEvidence(evidenceWith([{ ...mergedPullRequest(3), ...notMerged }])).pull_requests[0]?.state, 'open');
});

const badPullRequests: [string, object][] = [
  ['a release of one that was not merged', { ...notMerged, release: { state: 'unknown' } }],
  ['a revert of one that was not merged', { ...notMerged, revert: { state: 'unknown' } }],
  ['a release without its tag', { release: { state: 'released' } }],
  ['a revert without its commit', { revert: { state: 'reverted', committed_at: '2026-03-14T10:00:00Z' } }],
  ['an id of another repository', { id: 'github:example-org/other#3' }],
  ['an address on another host', { url: 'https://example.com/example-org/example-repo/pull/3' }],
  ['an unknown state', { state: 'shipped' }],
  ['merged without a merge time', { merged_at: null }],
  ['open with a merge time', { state: 'open', closed_at: null, reached_default_branch: null }],
  ['merged into the default branch but not reaching it', { reached_default_branch: false }],
  ['open but reaching the default branch', { state: 'open', merged_at: null }],
  ['closed without a closing time', { state: 'closed_unmerged', merged_at: null, closed_at: null, reached_default_branch: null }],
  ['a commit that is not hexadecimal', { head_commit: '../../etc' }],
  ['a time that is not ISO', { created_at: 'yesterday' }],
  ['a million-character title', { title: 'x'.repeat(1_000_000) }],
  ['too many labels', { labels: Array.from({ length: 1_000 }, () => 'label') }],
  ['an unknown check outcome', { checks: { merge_commit: null, head_commit: { commit: HEAD_COMMIT, summary: 'passed', runs: [{ name: 'test', outcome: 'great' }] } } }],
  ['a passed summary with a failed run', { checks: headChecks({ summary: 'passed', runs: [{ name: 'a', outcome: 'success' }, { name: 'b', outcome: 'failure' }] }) }],
  ['a passed summary with no runs', { checks: headChecks({ summary: 'passed', runs: [] }) }],
  ['a none summary with a failed run', { checks: headChecks({ summary: 'none', runs: [{ name: 'a', outcome: 'failure' }] }) }],
  ['head checks read at another commit', { checks: headChecks({ commit: 'c'.repeat(40) }) }],
  ['merge checks read at another commit', { checks: { ...mergedPullRequest(3).checks, merge_commit: { commit: HEAD_COMMIT, summary: 'none', runs: [] } } }],
  ['checks at a merge commit that is not named', { merge_commit: null }],
  ['no checks at a merge commit that is named', { checks: { ...mergedPullRequest(3).checks, merge_commit: null } }],
  ['two results for one commit', { merge_commit: HEAD_COMMIT, checks: { merge_commit: { commit: HEAD_COMMIT, summary: 'passed', runs: [{ name: 'a', outcome: 'success' }] }, head_commit: { commit: HEAD_COMMIT, summary: 'failed', runs: [{ name: 'a', outcome: 'failure' }] } } }],
  ['reaching the default branch with no merge commit', { ...elsewhereWithoutCommit, reached_default_branch: true }],
  ['known not to reach the default branch with no merge commit', { ...elsewhereWithoutCommit, reached_default_branch: false }],
  ['checks at the merge commit alone', { checks: { merge_commit: mergedPullRequest(3).checks.merge_commit } }],
];
for (const [name, change] of badPullRequests) {
  test(`rejects ${name}`, () => {
    assert.throws(() => parseRepositoryEvidence(evidenceWith([{ ...mergedPullRequest(3), ...change }])), { code: 'evidence_unusable' });
  });
}

test('rejects pull requests that are repeated, out of order or too many', () => {
  const rejected = (numbers: number[]) => assert.throws(() => parseRepositoryEvidence(evidenceWith(numbers.map(mergedPullRequest))), { code: 'evidence_unusable' });
  rejected([3, 3]);
  rejected([12, 3]);
  rejected(Array.from({ length: MAX_PULL_REQUESTS + 1 }, (_, index) => index + 1));
});

test('checks that could not be read say why, and hold no runs', () => {
  const unavailable = { summary: 'unavailable', unavailable_reason: 'commit_not_found' };
  const withHead = (changes: object) => evidenceWith([{ ...mergedPullRequest(3), checks: headChecks(changes) }]);
  assert.equal(parseRepositoryEvidence(withHead(unavailable)).pull_requests[0]?.checks.head_commit.unavailable_reason, 'commit_not_found');
  for (const wrong of [{ summary: 'unavailable' }, { unavailable_reason: 'commit_not_found' }, { ...unavailable, runs: [{ name: 'a', outcome: 'success' }] }]) {
    assert.throws(() => parseRepositoryEvidence(withHead(wrong)), /checks/);
  }
});

test('rejects more checks in all than one file may hold', () => {
  const runs = Array.from({ length: 2_000 }, () => ({ name: 'test', outcome: 'success' }));
  const full = (number: number) => {
    const pullRequest = mergedPullRequest(number);
    return { ...pullRequest, checks: { merge_commit: { ...pullRequest.checks.merge_commit, runs }, head_commit: { commit: HEAD_COMMIT, summary: 'passed', runs } } };
  };
  assert.throws(() => parseRepositoryEvidence(evidenceWith(Array.from({ length: 26 }, (_, index) => full(index + 1)))), /more than 100000 checks/);
});

test('says how the pull requests were chosen and whether that is all of them', () => {
  const raw = evidenceWith([mergedPullRequest(3), mergedPullRequest(12)]);
  const accepts = (changes: object) => assert.doesNotThrow(() => parseRepositoryEvidence({ ...raw, ...changes }), JSON.stringify(changes));
  const rejects = (changes: object) => assert.throws(() => parseRepositoryEvidence({ ...raw, ...changes }), { code: 'evidence_unusable' }, JSON.stringify(changes));
  const newest = { kind: 'newest', count: 2 };
  accepts({ selection: newest });
  accepts({ selection: newest, complete: false, incomplete_reason: 'newest_limit' });
  accepts({ selection: { kind: 'numbers', numbers: [3, 12] } });

  rejects({ selection: undefined });
  rejects({ complete: undefined });
  rejects({ selection: newest, complete: false });
  rejects({ selection: newest, incomplete_reason: 'newest_limit' });
  rejects({ complete: false, incomplete_reason: 'newest_limit' });
  rejects({ selection: { kind: 'newest', count: 1 } });
  rejects({ selection: { kind: 'numbers', numbers: [3] } });
});

test('rejects another host, an unsafe repository name and a bad schema_version', () => {
  const raw = evidenceWith([]);
  assert.throws(() => parseRepositoryEvidence({ ...raw, repository: { ...raw.repository, host: 'example.com' } }));
  for (const name of ['..', '.', 'a/b', 'a b', '', 'x'.repeat(101)]) {
    assert.throws(() => parseRepositoryEvidence({ ...raw, repository: { ...raw.repository, name } }), `name ${name}`);
  }
  assert.throws(() => parseRepositoryEvidence({ ...raw, schema_version: 0 }), { code: 'evidence_unusable' });
});

test('a file that does not fit is refused in one sentence that repeats nothing from the file', () => {
  const refusalOf = (raw: unknown): string => {
    try {
      parseRepositoryEvidence(raw);
    } catch (error) {
      assert.ok(error instanceof RepositoryEvidenceError);
      assert.equal(error.code, 'evidence_unusable');
      return error.message;
    }
    return assert.fail('the file was accepted');
  };
  const { selection, complete, incomplete_reason, ...shared } = evidenceWith([]);
  const { merge_commit, head_commit, ...flatChecks } = { ...mergedPullRequest(3).checks, commit: MERGE_COMMIT, commit_kind: 'merge_commit', summary: 'none', runs: [] };
  const earlierFormat = { ...shared, window: { since: null, until: null }, pull_requests: [{ ...mergedPullRequest(3), checks: flatChecks }] };
  assert.equal(refusalOf(earlierFormat), 'This is not a repository evidence file that this version can use (its field "selection" is missing or not usable); collect it again.');

  assert.match(refusalOf(evidenceWith([{ ...mergedPullRequest(3), id: 'x' }])), /\(its field "pull_requests\.0\.id": does not match the repository and number\)/);
  assert.match(refusalOf({ ...evidenceWith([]), schema_version: '\u001b[2J'.repeat(1_000) }), /its field "schema_version" is missing or not usable/);
  for (const raw of [null, 'hello', [], 7]) {
    assert.match(refusalOf(raw), /can use \(it is not a JSON object\); collect/);
  }
});

test('accepts one result recorded for a merge with no commit of its own, and reach that is not known', () => {
  const same = { commit: HEAD_COMMIT, summary: 'failed', runs: [{ name: 'a', outcome: 'failure' }] };
  const fastForward = { ...mergedPullRequest(3), merge_commit: HEAD_COMMIT, checks: { merge_commit: same, head_commit: { ...same } } };
  assert.doesNotThrow(() => parseRepositoryEvidence(evidenceWith([fastForward, { ...mergedPullRequest(4), ...elsewhereWithoutCommit }])));
});

test('rejects a pull request outside the window the file says it covers', () => {
  const march = { kind: 'window', since: '2026-03-01T00:00:00.000Z', until: '2026-03-12T10:00:00.000Z' };
  const accepts = (changes: object, selection: object) => assert.doesNotThrow(() => parseRepositoryEvidence({ ...evidenceWith([{ ...mergedPullRequest(3), ...changes }]), selection }));
  const rejects = (changes: object, selection: object) =>
    assert.throws(() => parseRepositoryEvidence({ ...evidenceWith([{ ...mergedPullRequest(3), ...changes }]), selection }), { code: 'evidence_unusable', message: /window/ });
  // Merged exactly at the end, and updated later: the time of the merge decides.
  accepts({ updated_at: '2026-05-01T00:00:00Z' }, march);
  rejects({ merged_at: '2026-03-12T10:00:01Z' }, march);
  rejects({ merged_at: '2026-02-28T23:59:59Z' }, { ...march, until: null });
});

test('accepts ordinary branch names and rejects one that could change a request path', () => {
  for (const name of ['main', 'release/2026.1', '_a-b']) {
    assert.ok(BranchNameSchema.safeParse(name).success, name);
  }
  for (const name of ['', '/main', 'main/', 'a//b', 'a..b', '../x', 'a/./b', '.main', 'a?b', 'a#b', 'a%2fb', 'a b', 'main\n', 'x'.repeat(256)]) {
    assert.ok(!BranchNameSchema.safeParse(name).success, name);
  }
});

test('a part names the pull requests that could not be read', () => {
  const read = (changes: object) => parseRepositoryEvidence({ ...evidenceWith([mergedPullRequest(3)]), ...changes });
  const part = { complete: false, incomplete_reason: 'request_limit', not_read: [5, 9] };
  assert.deepEqual(read(part).not_read, [5, 9]);
  assert.deepEqual(read({ ...part, selection: { kind: 'numbers', numbers: [3, 5, 9] } }).not_read, [5, 9]);
  read({ ...part, selection: { kind: 'newest', count: 3 } });

  const refused = [
    { ...part, not_read: undefined },
    { ...part, not_read: [] },
    { ...part, not_read: [3] },
    { ...part, not_read: [9, 5] },
    { ...part, complete: true },
    { ...part, complete: true, incomplete_reason: null },
    { ...part, selection: { kind: 'numbers', numbers: [3, 5] } },
    { ...part, selection: { kind: 'newest', count: 2 } },
  ];
  for (const changes of refused) {
    assert.throws(() => read(changes), RepositoryEvidenceError, JSON.stringify(changes));
  }
});
