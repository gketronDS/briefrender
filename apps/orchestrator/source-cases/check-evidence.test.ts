import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkEvidence } from './check-evidence.ts';
import type { Locator } from './case-schema.ts';
import { SAMPLE_FILES, sampleSourceCase, sha256Of } from './testing/sample-case.ts';

const bytesOf = (text: string) => new TextEncoder().encode(text);

// Looks for `excerpt` at `locator` in one file, and gives the result for that piece of evidence.
async function lookUp(content: string, locator: Locator, excerpt: string) {
  const sourceCase = sampleSourceCase();
  sourceCase.input.sources[0]!.sha256 = sha256Of(content);
  const piece = sourceCase.claims.required[0]!.evidence[0]!;
  piece.locator = locator;
  piece.supporting_excerpt = excerpt;
  const { evidence } = await checkEvidence(sourceCase, async (source) => bytesOf(source.id === 'changelog' ? content : SAMPLE_FILES[source.path]!));
  return evidence[0]!;
}

test('a quote is found at its lines, also when it runs over two of them', async () => {
  const content = 'one\ntwo and\n   three\nfour';
  assert.equal((await lookUp(content, { type: 'line_range', start: 2, end: 3 }, 'two and three')).result, 'found');
});

test('a quote on another line, a changed word and a line that is not there are not found', async () => {
  const content = 'one\ntwo\nthree';
  assert.equal((await lookUp(content, { type: 'line_range', start: 1, end: 2 }, 'three')).result, 'not_found');
  assert.equal((await lookUp(content, { type: 'line_range', start: 1, end: 1 }, 'once')).result, 'not_found');
  assert.match((await lookUp(content, { type: 'line_range', start: 3, end: 9 }, 'three')).reason!, /only 3 lines/);
});

const notebook = JSON.stringify({
  cells: [
    { cell_type: 'markdown', source: ['# Pilot\n', 'Eight weeks.'] },
    { cell_type: 'code', source: 'show()', outputs: [{ text: ['saved 12%\n'] }, { data: { 'text/plain': ['route A'] } }] },
  ],
});

test('a notebook quote is looked up in the words or the output of its cell', async () => {
  assert.equal((await lookUp(notebook, { type: 'notebook_cell', cell: 1, part: 'source' }, 'Pilot Eight weeks.')).result, 'found');
  assert.equal((await lookUp(notebook, { type: 'notebook_cell', cell: 2, part: 'output' }, 'saved 12%')).result, 'found');
  assert.equal((await lookUp(notebook, { type: 'notebook_cell', cell: 2, part: 'output' }, 'route A')).result, 'found');
  assert.equal((await lookUp(notebook, { type: 'notebook_cell', cell: 2, part: 'source' }, 'saved 12%')).result, 'not_found');
  assert.equal((await lookUp(notebook, { type: 'notebook_cell', cell: 3, part: 'source' }, 'saved 12%')).result, 'not_found');
});

test('a JSON value is looked up by its pointer', async () => {
  const record = JSON.stringify({ pulls: [{ 'a/b': 'Merged on Monday' }] });
  assert.equal((await lookUp(record, { type: 'json_pointer', pointer: '/pulls/0/a~1b' }, 'Merged on Monday')).result, 'found');
  assert.equal((await lookUp(record, { type: 'json_pointer', pointer: '/pulls/1' }, 'Merged on Monday')).result, 'not_found');
});

test('half a word or half a number is not a quote', async () => {
  const at: Locator = { type: 'line_range', start: 1, end: 1 };
  assert.equal((await lookUp('costs rose 120%', at, '20%')).result, 'not_found');
  assert.equal((await lookUp('costs rose 120%, not 20%', at, '20%')).result, 'found');
  assert.equal((await lookUp('unsafe', at, 'safe')).result, 'not_found');
  assert.equal((await lookUp('safely', at, 'safe')).result, 'not_found');
});

test('an accent counts the same however it is stored', async () => {
  assert.equal((await lookUp('cafe\u0301', { type: 'line_range', start: 1, end: 1 }, 'caf\u00e9')).result, 'found');
});

test('a quote is not put together from two outputs, and a list has no quotable length', async () => {
  const twoOutputs = JSON.stringify({ cells: [{ outputs: [{ text: 'saved' }, { text: '12%' }] }] });
  assert.equal((await lookUp(twoOutputs, { type: 'notebook_cell', cell: 1, part: 'output' }, 'saved 12%')).result, 'not_found');
  assert.equal((await lookUp('{"a":[1,2,3]}', { type: 'json_pointer', pointer: '/a/length' }, '3')).result, 'not_found');
  assert.equal((await lookUp('{"~1":"yes"}', { type: 'json_pointer', pointer: '/~01' }, 'yes')).result, 'found');
});

test('a file that is no notebook does not hold a notebook quote', async () => {
  assert.equal((await lookUp('# words', { type: 'notebook_cell', cell: 1, part: 'source' }, 'words')).result, 'not_found');
});

test('a place that code cannot read is left to a person, never called found', async () => {
  const check = await lookUp('anything', { type: 'pdf_page', page: 1 }, 'anything');
  assert.equal(check.result, 'needs_person');
  assert.match(check.reason!, /a person has to look/);
});

test('a source with another fingerprint is a problem, and its quotes are not checked', async () => {
  const { sources, evidence } = await checkEvidence(sampleSourceCase(), async () => bytesOf('something else'));
  assert.match(sources[0]!.problem!, /fingerprint differs/);
  assert.ok(evidence.every((check) => check.result === 'no_source'));
});

test('a file that may not be kept can be absent; a kept one cannot', async () => {
  const sourceCase = sampleSourceCase();
  sourceCase.input.sources[1] = { ...sourceCase.input.sources[1]!, kind: 'git_file', repository: 'https://example.com/r', commit: 'a'.repeat(40) };
  const { sources } = await checkEvidence(sourceCase, async () => null);
  assert.deepEqual(sources.map((source) => source.problem), ['CHANGELOG.md is missing', null]);
});
