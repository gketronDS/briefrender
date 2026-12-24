import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Selection } from '../../../../packages/contracts/src/repository-evidence.ts';
import { describeCoverage, describeMoment } from './describe-record.ts';

function days(since: string | null, until: string | null): Selection {
  return { kind: 'window', since: since && `${since}T00:00:00.000Z`, until: until && `${until}T23:59:59.999Z` };
}

const cases: [Selection, string][] = [
  [days('2026-12-21', '2026-12-24'), 'pull requests from 21 to 24 December 2026'],
  [days('2026-11-28', '2026-12-04'), 'pull requests from 28 November to 4 December 2026'],
  [days('2025-12-28', '2026-01-04'), 'pull requests from 28 December 2025 to 4 January 2026'],
  // The same month of two years is not one month.
  [days('2025-12-21', '2026-12-24'), 'pull requests from 21 December 2025 to 24 December 2026'],
  [days('2026-12-21', '2026-12-21'), 'pull requests of 21 December 2026'],
  [days('2026-12-21', null), 'pull requests from 21 December 2026 on'],
  [days(null, '2026-12-24'), 'pull requests up to 24 December 2026'],
  [days(null, null), 'pull requests of any day'],
  [{ kind: 'newest', count: 30 }, 'the most recently updated pull requests, at most 30'],
  [{ kind: 'numbers', numbers: [12] }, 'only pull request 12'],
  [{ kind: 'numbers', numbers: [12, 15, 20] }, 'only pull requests 12, 15 and 20'],
  [{ kind: 'numbers', numbers: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] }, 'only pull requests 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 and 2 more'],
];

for (const [selection, coverage] of cases) {
  test(`a record covers ${coverage}`, () => {
    assert.equal(describeCoverage(selection), coverage);
  });
}

test('the moment of a record is in UTC, to the minute', () => {
  assert.equal(describeMoment('2026-12-24T07:12:40.767Z'), '24 December 2026 at 07:12 UTC');
});
