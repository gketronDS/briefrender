import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftWarnings } from './draft-warnings.ts';
import { samplePullRequest } from './testing/sample-evidence.ts';

function merged(number: number, title: string, labels: string[] = []) {
  const digits = `${number}`.padEnd(40, '0');
  return samplePullRequest(number, { head: digits, merge: digits.replace(/0$/, '1'), changes: { title, labels } });
}

test('a merged revert is named, in the ways GitHub and people write it', () => {
  const warnings = draftWarnings([merged(3, 'Revert "Add the export"'), merged(4, 'revert(cli): add a command'), merged(5, 'Add a revert button'), merged(8, 'chore: revert the export')]);
  assert.deepEqual(warnings, ['Look at pull requests 3, 4, 8: the title says that an earlier change was taken back. The brief may still list that change.']);
});

test('an open revert has taken nothing back', () => {
  assert.deepEqual(draftWarnings([samplePullRequest(3, { head: 'a'.repeat(40), changes: { title: 'Revert "Add the export"' } })]), []);
});

test('a title or a label about security is named', () => {
  const warnings = draftWarnings([merged(3, 'Escape names', ['Security']), merged(6, 'Fix CVE-2026-1234'), merged(7, 'Secure the lid')]);
  assert.deepEqual(warnings, ['Look at pull requests 3, 6: a title or label mentions security. Decide whether a client may see it.']);
});
