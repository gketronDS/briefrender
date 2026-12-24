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

test('a file source cannot leave the repository, and its lines are in order', () => {
  const badPaths = ['/etc/passwd', '../secret', 'a/../../b', 'a\\b', 'C:/x', ''];
  for (const path of badPaths) {
    const brief = validBrief();
    brief.facts[0] = { id: 'f1', statement: 's', source: { kind: 'file', path } };
    assert.equal(issuesOf(brief)[0]?.code, 'invalid_brief', path);
  }
  const brief = validBrief();
  brief.facts[0] = { id: 'f1', statement: 's', source: { kind: 'file', path: 'a..b/c.ts', lines: [9, 3] } };
  assertOneIssue(brief, 'invalid_brief', /lines: the first line must not come after the last/);
});

test('a duplicate fact id and an unknown fact id are refused', () => {
  const duplicate = validBrief();
  (duplicate.facts[1] as { id: string }).id = 'f1';
  duplicate.slides = duplicate.slides.slice(0, 2);
  assertOneIssue(duplicate, 'duplicate_fact_id', /^Fact id "f1" is used more than once/);

  const unknown = validBrief();
  unknown.slides[1] = { kind: 'points', heading: 'Done', points: [{ text: 'x', fact_ids: ['f1', 'f9'] }] };
  assertOneIssue(unknown, 'unknown_fact_id', /^Slide 2, point 1 cites "f9", which is not a fact in the brief/);
});

test('control, bidirectional, surrogate and XML-forbidden characters are refused and named, not shown', () => {
  for (const character of ['\0', '\u001b', '\n', '\u0085', '\u202e', '\u2028', '\ud800', '\ufffe']) {
    const brief = validBrief();
    brief.slides[0] = { kind: 'title', heading: `a${character}b` };
    const [issue] = issuesOf(brief);
    assert.equal(issue?.code, 'unsupported_characters');
    assert.ok(!issue?.message.includes(character));
    assert.match(issue?.message ?? '', /slides\.0\.heading.*U\+[0-9A-F]{4}/);
  }
});

test('blank text is refused, because the deck reader would drop its shape', () => {
  const brief = validBrief();
  brief.slides[1] = { kind: 'points', heading: ' \u00a0', points: [{ text: 'x', fact_ids: ['f1'] }] };
  assertOneIssue(brief, 'invalid_brief', /slides\.1\.heading: must not be blank/);
});

test('limits: counts and lengths one past the end are refused', () => {
  const cases: ((brief: ReturnType<typeof validBrief>) => void)[] = [
    (brief) => (brief.facts = []),
    (brief) => (brief.facts = Array.from({ length: 201 }, (_, index) => ({ ...brief.facts[0], id: `f${index}` }))),
    (brief) => (brief.slides = []),
    (brief) => (brief.slides = Array(21).fill({ kind: 'title', heading: 'x' })),
    (brief) => ((brief.facts[0] as { statement: string }).statement = 'x'.repeat(301)),
    (brief) => ((brief.facts[0] as { value: string | number }).value = 'x'.repeat(81)),
    (brief) => ((brief.facts[0] as { id: string }).id = 'F1'),
    (brief) => (brief.slides[1] = { kind: 'points', heading: 'x', points: [{ text: 'x'.repeat(91), fact_ids: ['f1'] }] }),
    (brief) => (brief.slides[1] = { kind: 'points', heading: 'x', points: Array(4).fill({ text: 'x', fact_ids: ['f1'] }) }),
    (brief) => (brief.slides[1] = { kind: 'video', heading: 'x' }),
    (brief) => (brief.schema_version = 2),
  ];
  for (const [index, change] of cases.entries()) {
    const brief = validBrief();
    change(brief);
    assert.equal(issuesOf(brief)[0]?.code, 'invalid_brief', `case ${index}`);
  }
});

test('readBrief refuses a 10 MB file before parsing it, and text that is not JSON', () => {
  const huge = readBrief(new Uint8Array(10_000_000).fill(0x20));
  assert.equal(huge.status === 'refused' && huge.issues[0]?.code, 'brief_too_large');
  for (const bytes of [Buffer.from('{"title": \u001b['), Buffer.from([0x22, 0xff, 0x22]), Buffer.from('')]) {
    const refused = readBrief(bytes);
    assert.deepEqual(refused, { status: 'refused', issues: [{ code: 'not_json', message: 'The brief is not valid JSON text in UTF-8.' }] });
  }
  assert.ok(MAX_BRIEF_BYTES < 10_000_000);
  assert.equal(readBrief(Buffer.from(JSON.stringify(validBrief()))).status, 'valid');
});

test('printable shows file text on one line, escaped and shortened', () => {
  assert.equal(printable('a"b\n'), '"a\\"b\\n"');
  assert.equal(printable('\u001b[31m\u009b\u202e'), '"\\u001b[31m\\u009b\\u202e"');
  assert.equal(printable('x'.repeat(200)), `"${'x'.repeat(80)}…"`);
});
