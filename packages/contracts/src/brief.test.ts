import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_BRIEF_BYTES, parseBrief, readBrief } from './brief.ts';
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
      { kind: 'chart', heading: 'Tests', chart: { categories: ['pass', 'fail'], values: [9, 0], unit: 'tests', fact_ids: ['f2'] } },
      { kind: 'code', heading: 'How', code: { text: 'npm test\n  --all', language: 'sh', fact_ids: ['f2'] } },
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
    { kind: 'delivery_count', repository: 'example-org/example.repo_1', collected_at: '2026-12-24T07:12:00Z', states: ['in_progress'], pull_requests: [] },
  ];
  for (const source of sources) {
    const brief = validBrief();
    brief.facts[0] = { id: 'f1', statement: 's', source };
    assert.equal(parseBrief(brief).status, 'valid', source.kind);
    brief.facts[0] = { id: 'f1', statement: 's', source: { ...source, extra: 1 } };
    assertOneIssue(brief, 'invalid_brief', /facts\.0\.source: unknown field "extra"/);
  }
});

test('a counted source names a repository, a time, known states and at most 300 pull requests', () => {
  const source = { kind: 'delivery_count', repository: 'a/b', collected_at: '2026-12-24T07:12:00Z', states: ['dropped'], pull_requests: [1] };
  const wrong: [field: string, value: unknown][] = [
    ['repository', 'b'], ['repository', 'a/b/c'], ['repository', 'a/b\u202e'], ['collected_at', '24 December'], ['states', []], ['states', ['done']],
    ['pull_requests', [0]], ['pull_requests', Array.from({ length: 301 }, (_, index) => index + 1)],
  ];
  for (const [field, value] of wrong) {
    const brief = validBrief();
    brief.facts[0] = { id: 'f1', statement: 's', source: { ...source, [field]: value } };
    assertOneIssue(brief, 'invalid_brief', new RegExp(`facts\\.0\\.source\\.${field}`));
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

test('a point, a chart and a code block that cite no fact are refused', () => {
  const brief = validBrief();
  brief.slides[1] = { kind: 'points', heading: 'Done', points: [{ text: 'Two merged', fact_ids: [] }, { text: 'No list at all' }] };
  brief.slides[2] = { kind: 'chart', heading: 'T', chart: { categories: ['a', 'b'], values: [1, 2], fact_ids: [] } };
  brief.slides[3] = { kind: 'code', heading: 'H', code: { text: 'x', fact_ids: [] } };
  brief.slides[4] = { kind: 'closing', heading: 'Next', points: [{ text: 'More', fact_ids: [] }] };
  const issues = issuesOf(brief);
  assert.deepEqual(issues.map((issue) => issue.code), Array(5).fill('claim_without_fact'));
  assert.equal(issues[1]?.message, 'Slide 2, point 2 cites no fact; add the id of at least one fact to its fact_ids.');
  assert.match(issues[2]?.message ?? '', /^Slide 3, the chart cites no fact/);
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

test('a subtitle with no title slide to show it is refused, not dropped', () => {
  const brief = { ...validBrief(), subtitle: 'Numbers are unaudited' };
  assert.equal(parseBrief(brief).status, 'valid');
  brief.slides = brief.slides.slice(1);
  assertOneIssue(brief, 'subtitle_without_title_slide', /^The brief has a subtitle but no title slide to show it on; add a title slide or remove the subtitle\.$/);
});

test('a chart needs one value per category, and no negative value', () => {
  const brief = validBrief();
  brief.slides[2] = { kind: 'chart', heading: 'T', chart: { categories: ['a', 'b'], values: [1, 2, 3], fact_ids: ['f2'] } };
  assertOneIssue(brief, 'chart_length_mismatch', /^Slide 3, the chart has 2 categories but 3 values/);
  brief.slides[2] = { kind: 'chart', heading: 'T', chart: { categories: ['a', 'b'], values: [1, -2], fact_ids: ['f2'] } };
  assertOneIssue(brief, 'negative_chart_value', /^Slide 3, the chart has the negative value -2/);
});

test('code is at most 12 lines of 80 columns', () => {
  const withCode = (text: string) => {
    const brief = validBrief();
    brief.slides[3] = { kind: 'code', heading: 'H', code: { text, fact_ids: ['f2'] } };
    return brief;
  };
  const longest = Array(12).fill('x'.repeat(80)).join('\n');
  assert.equal(parseBrief(withCode(longest)).status, 'valid');
  assertOneIssue(withCode(`${longest}\n`), 'invalid_brief', /at most 12 lines/);
  assertOneIssue(withCode('x'.repeat(81)), 'invalid_brief', /at most 80 columns/);
  assertOneIssue(withCode('a\tb'), 'unsupported_characters', /U\+0009/);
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

// The brief as JSON text, with `number` written exactly as given.
function briefTextWith(place: 'fact value' | 'chart value', number: string): Uint8Array {
  const brief = validBrief();
  if (place === 'fact value') {
    (brief.facts[0] as { value: unknown }).value = 'NUMBER';
  } else {
    brief.slides[2] = { kind: 'chart', heading: 'T', chart: { categories: ['a', 'b'], values: ['NUMBER', 1], fact_ids: ['f2'] } };
  }
  return Buffer.from(JSON.stringify(brief).replace('"NUMBER"', number));
}

test('a number that would change when it is read is refused', () => {
  const cases: ['fact value' | 'chart value', string, string][] = [
    ['fact value', '9007199254740993', '9007199254740992'],
    ['fact value', '0.1000000000000000055', '0.1'],
    ['chart value', '999999999999999.95', '1000000000000000'],
    ['chart value', '1e-400', '0'],
  ];
  for (const [place, written, shown] of cases) {
    const reading = readBrief(briefTextWith(place, written));
    assert.ok(reading.status === 'refused', written);
    const message = `The number ${written} cannot be kept exactly (it would read ${shown}); round it, or give a fact's value as text.`;
    assert.deepEqual(reading.issues, [{ code: 'number_not_exact', message }]);
  }
});

// These read as themselves, so the sentence must not say that they would read as another number.
// They are refused because a neighbour reads the same: 9007199254740993 becomes ...992 too.
test('a whole number beyond the safe range is refused as too large, not as changed', () => {
  for (const written of ['9007199254740992', '-9007199254740992', '1e16', '10000000000000000.0']) {
    const reading = readBrief(briefTextWith('fact value', written));
    assert.ok(reading.status === 'refused', written);
    const message = `The number ${written} is too large to be kept reliably; round it, or give a fact's value as text.`;
    assert.deepEqual(reading.issues, [{ code: 'number_not_exact', message }]);
  }
});

test('a number that keeps its value is accepted, however it is written', () => {
  for (const written of ['2.50', '-0.10', '0', '0.000', '1e3', '1.5E+3', '120e-2', '0.0000001', '9007199254740991', '480']) {
    assert.equal(readBrief(briefTextWith('fact value', written)).status, 'valid', written);
  }
  const longNumber = readBrief(briefTextWith('fact value', `0.${'0'.repeat(400_000)}1`));
  assert.equal(longNumber.status === 'refused' && longNumber.issues[0]?.code, 'number_not_exact');
});

test('a fact may hold joiners and direction marks, which some scripts and emoji need', () => {
  const brief = validBrief();
  (brief.facts[0] as { statement: string }).statement = 'Release 👩‍💻 by می‌خواهم \u200f(1)';
  assert.equal(parseBrief(brief).status, 'valid');
});

// --- code beside a picture -----------------------------------------------------------------

// The change of the brief's one slide of this kind; f1 is a file, f2 a test run, f3 a commit.
function besidePictureBrief(slide: Record<string, unknown> = {}) {
  const brief = validBrief();
  brief.facts[0] = { id: 'f1', statement: 'The code.', source: { kind: 'file', path: 'src/pay.ts', lines: [1, 2] } };
  brief.facts.push({ id: 'f3', statement: 'A commit.', source: { kind: 'git_commit', sha: SHA } });
  const picture = { path: 'shots/paid.png', shows: 'The page after paying', fact_ids: ['f2'] };
  const code = { text: 'pay();', fact_ids: ['f1'] };
  brief.slides = [{ kind: 'code_beside_picture', heading: 'Paying', picture, code, ...slide }];
  return brief;
}

test('code beside a picture needs somebody who saw the picture, and a file for the code', () => {
  assert.equal(parseBrief(besidePictureBrief()).status, 'valid');
  const pictureCiting = (...factIds: string[]) => besidePictureBrief({ picture: { path: 'a.png', shows: 'x', fact_ids: factIds } });
  // Code, a commit or a pull request does not say what the app did.
  assertOneIssue(pictureCiting('f1'), 'picture_without_observation', /^Slide 1, the picture/);
  assertOneIssue(pictureCiting('f3'), 'picture_without_observation', /^Slide 1, the picture/);
  assertOneIssue(pictureCiting(), 'claim_without_fact', /^Slide 1, the picture cites no fact/);
  assertOneIssue(pictureCiting('f2', 'f9'), 'unknown_fact_id', /f9/);
  assert.equal(parseBrief(pictureCiting('f1', 'f2')).status, 'valid', 'one observation is enough');
  const codeCiting = (...factIds: string[]) => besidePictureBrief({ code: { text: 'pay();', fact_ids: factIds } });
  assertOneIssue(codeCiting('f2'), 'code_without_file', /^Slide 1, the code/);
  const folderAsFile = besidePictureBrief();
  folderAsFile.facts[0] = { id: 'f1', statement: 'A folder.', source: { kind: 'file', path: 'src/pay/' } };
  assertOneIssue(folderAsFile, 'code_without_file', /plain path/);
});

test('the path of a picture stays in the folder of the brief', () => {
  const withPath = (path: string) => besidePictureBrief({ picture: { path, shows: 'x', fact_ids: ['f2'] } });
  assert.equal(parseBrief(withPath('a/b c.png')).status, 'valid');
  for (const path of ['../a.png', '/a.png', 'a/../../b.png', 'C:\\a.png', 'a\\b.png', './a.png', 'a//b.png', 'a/', 'https://example.com/a.png']) {
    assert.equal(parseBrief(withPath(path)).status, 'refused', path);
  }
});

test('code beside a picture is at most 14 lines of 56 columns', () => {
  const withCode = (text: string) => besidePictureBrief({ code: { text, fact_ids: ['f1'] } });
  const longest = Array(14).fill('x'.repeat(56)).join('\n');
  assert.equal(parseBrief(withCode(longest)).status, 'valid');
  assertOneIssue(withCode(`${longest}\n`), 'invalid_brief', /at most 14 lines/);
  assertOneIssue(withCode('x'.repeat(57)), 'invalid_brief', /at most 56 columns/);
});
