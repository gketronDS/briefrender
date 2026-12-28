import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Fact } from '../../../packages/contracts/src/brief.ts';
import { compareFacts, saysSomethingElse } from './fact-changes.ts';

const TESTS: Fact = { id: 'f_tests', statement: 'The tests pass.', value: 318, source: { kind: 'statement', by: 'Ana' } };
const NEXT: Fact = { id: 'f_next', statement: 'Refunds come next.', source: { kind: 'statement', by: 'Ana' } };

test('facts are matched by id, whatever their order', () => {
  const changes = compareFacts([TESTS, NEXT], [NEXT, { ...TESTS }]);
  assert.deepEqual(changes, { changed: [], added: [], removed: [], sameCount: 2 });
});

test('another value or statement says something else; another source does not', () => {
  const newValue: Fact = { ...TESTS, value: 324 };
  const newSource: Fact = { ...NEXT, source: { kind: 'statement', by: 'Ben' } };
  const { changed } = compareFacts([TESTS, NEXT], [newValue, newSource]);
  assert.deepEqual(changed, [
    { before: TESTS, after: newValue, saysSomethingElse: true },
    { before: NEXT, after: newSource, saysSomethingElse: false },
  ]);
  assert.equal(compareFacts([TESTS], [{ ...TESTS, statement: 'All tests pass.' }]).changed[0]?.saysSomethingElse, true);
});

test('new and missing facts are listed apart', () => {
  const changes = compareFacts([TESTS], [NEXT]);
  assert.deepEqual(changes, { changed: [], added: [NEXT], removed: [TESTS], sameCount: 0 });
});

test('a source that reports another result says something else; a newer commit does not', () => {
  const run = (passed: number, failed: number, commit: string): Fact => ({ ...NEXT, source: { kind: 'test_run', command: 'npm test', passed, failed, commit } });
  const pull = (state: 'open' | 'merged'): Fact => ({ ...NEXT, source: { kind: 'pull_request', number: 7, state, head_sha: 'abcdef1' } });
  assert.equal(saysSomethingElse(run(318, 0, 'abcdef1'), run(300, 18, 'abcdef1')), true);
  assert.equal(saysSomethingElse(run(318, 0, 'abcdef1'), run(318, 0, 'abcdef2')), false);
  assert.equal(saysSomethingElse(pull('open'), pull('merged')), true);
});
