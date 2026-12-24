import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_BRIEF_BYTES, parseBrief, printable, readBrief } from './brief.ts';
import type { BriefIssue } from './brief.ts';

const SHA = '4be1c02d9f';

// A small valid brief, as plain JSON, that each test changes in one place.
function validBrief() {
  return {
    schema_version: 1,
    title: 'Week 12',
    facts: [
      { id: 'f1', statement: 'Two pull requests merged.', value: 2, source: { kind: 'pull_request', number: 7, state: 'merged', head_sha: SHA } },
      { id: 'f2', statement: 'All tests pass.', source: { kind: 'test_run', command: 'npm test', passed: 9, failed: 0, commit: SHA } },
    ] as Record<string, unknown>[],
    slides: [
      { kind: 'title', heading: 'What we delivered' },
      { kind: 'points', heading: 'Done', points: [{ text: 'Two merged', fact_ids: ['f1'] }] },
      { kind: 'closing', heading: 'Next' },
    ] as Record<string, unknown>[],
  };
}

function issuesOf(raw: unknown): BriefIssue[] {
  const parsed = parseBrief(raw);
  assert.equal(parsed.status, 'refused', 'the brief should be refused');
  return parsed.status === 'refused' ? parsed.issues : [];
}

function assertOneIssue(raw: unknown, code: string, message: RegExp): void {
  const issues = issuesOf(raw);
  assert.deepEqual(issues.map((issue) => issue.code), [code], JSON.stringify(issues));
  assert.match(issues[0]?.message ?? '', message);
}

test('a valid brief is read with every slide kind', () => {
  const parsed = parseBrief(validBrief());
  assert.equal(parsed.status, 'valid', JSON.stringify(parsed));
  assert.deepEqual(parsed.status === 'valid' && parsed.brief, validBrief());
});

test('every source kind is read, and a wrong field in one is refused', () => {
  const sources = [
    { kind: 'git_commit', sha: SHA, summary: 'fix' },
    { kind: 'pull_request', number: 1, state: 'open', head_sha: SHA, title: 'A' },
    { kind: 'test_run', command: 'npm test', passed: 1, failed: 0, commit: SHA },
    { kind: 'file', path: 'src/a.ts', commit: SHA, lines: [3, 9] },
    { kind: 'document', name: 'Plan', locator: 'page 2' },
    { kind: 'statement', by: 'The team lead' },
  ];
  for (const source of sources) {
    const brief = validBrief();
    brief.facts[0] = { id: 'f1', statement: 's', source };
    assert.equal(parseBrief(brief).status, 'valid', source.kind);
    brief.facts[0] = { id: 'f1', statement: 's', source: { ...source, extra: 1 } };
    assertOneIssue(brief, 'invalid_brief', /facts\.0\.source: unknown field "extra"/);
  }
});
