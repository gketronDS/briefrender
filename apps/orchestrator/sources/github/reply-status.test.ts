import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commitNotFound, repositoryNotFound } from './github-errors.ts';
import { readAllowance, refusalForStatus } from './reply-status.ts';

const REPOSITORY = { owner: 'example-org', name: 'example-repo' };

function refusal(reply: { status: number; headers?: Record<string, string> }, hasToken = true) {
  const response = new Response(null, reply);
  return refusalForStatus(response, { repository: REPOSITORY, hasToken, notFound: repositoryNotFound(REPOSITORY, hasToken) });
}

const usedUp = { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1775052300' };
const statusCases: [string, { status: number; headers?: Record<string, string> }, string, RegExp][] = [
  ['401', { status: 401 }, 'token_rejected', /does not accept the token/],
  ['403 with no allowance left', { status: 403, headers: usedUp }, 'allowance_used_up', /returns at 2026-04-01 14:05 UTC; ask for fewer/],
  ['429 with no allowance left', { status: 429, headers: { ...usedUp, 'x-ratelimit-reset': 'soon' } }, 'allowance_used_up', /within the hour/],
  ['403 with retry-after', { status: 403, headers: { 'retry-after': '60' } }, 'blocked_for_now', /in 60 seconds/],
  ['403 with retry-after and nothing left', { status: 403, headers: { ...usedUp, 'retry-after': '60' } }, 'blocked_for_now', /in 60 seconds/],
  ['429 with an odd retry-after', { status: 429, headers: { 'retry-after': 'later' } }, 'blocked_for_now', /in a few minutes/],
  ['403', { status: 403 }, 'access_refused', /lack permission/],
  ['404', { status: 404 }, 'repository_not_found', /no repository example-org\/example-repo/],
  ['301', { status: 301, headers: { location: 'https://example.com/' } }, 'repository_moved', /renamed or moved/],
  ['302', { status: 302 }, 'repository_moved', /renamed or moved/],
  ['307', { status: 307 }, 'repository_moved', /renamed or moved/],
  ['502', { status: 502 }, 'github_unavailable', /HTTP 502/],
  ['418', { status: 418 }, 'unexpected_status', /HTTP 418/],
];
for (const [name, reply, code, sentence] of statusCases) {
  test(`${name} is refused as ${code}`, () => {
    const refused = refusal(reply);
    assert.equal(refused.code, code);
    assert.match(refused.message, sentence);
  });
}

test('GitHub answers 422 for a commit it no longer has, which is a commit that is not found', () => {
  const notFound = commitNotFound(REPOSITORY, 'a'.repeat(40));
  assert.equal(refusalForStatus(new Response(null, { status: 422 }), { repository: REPOSITORY, hasToken: true, notFound }).code, 'commit_not_found');
  assert.equal(refusal({ status: 422 }).code, 'unexpected_status');
});

test('without a token, a used-up allowance advises setting one', () => {
  assert.match(refusal({ status: 403, headers: usedUp }, false).message, /set GITHUB_TOKEN/);
});

test('reads the allowance, and nothing from a header that is not a whole number', () => {
  assert.deepEqual(readAllowance(new Headers(usedUp)), { remaining: 0, resetAt: new Date('2026-04-01T14:05:00Z') });
  assert.equal(readAllowance(new Headers({ 'x-ratelimit-remaining': '-1' })), null);
  assert.equal(readAllowance(new Headers()), null);
});
