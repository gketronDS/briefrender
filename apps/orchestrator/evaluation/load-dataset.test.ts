import assert from 'node:assert/strict';
import { mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { findUnsafeCharacter, UNSAFE_TEXT } from '../../../packages/contracts/src/testing/unsafe-characters.ts';
import type { EvaluationCase } from './case-schema.ts';
import { MAX_CASE_BYTES, loadDataset } from './load-dataset.ts';
import { sampleCase, sampleManifest, writeDataset } from './testing/sample-dataset.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-dataset-'));
after(() => rm(scratch, { recursive: true, force: true }));

let folderCount = 0;
function nextFolder(): string {
  folderCount += 1;
  return join(scratch, `dataset-${folderCount}`);
}

async function problemsOf(folder: string): Promise<string> {
  const loading = await loadDataset(folder);
  assert.equal(loading.status, 'refused');
  return loading.status === 'refused' ? loading.problems.join('\n') : '';
}

test('a valid dataset is loaded, in the order of the manifest', async () => {
  const folder = await writeDataset(nextFolder(), sampleManifest(['b', 'a']), { a: sampleCase('a'), b: sampleCase('b') });
  const loading = await loadDataset(folder);
  assert.ok(loading.status === 'loaded');
  assert.equal(loading.dataset.manifest.version, 3);
  assert.deepEqual(loading.dataset.cases.map((evaluationCase) => evaluationCase.id), ['b', 'a']);
});

type Change = (evaluationCase: EvaluationCase) => unknown;
const refusedCases: [name: string, change: Change, expected: RegExp][] = [
  ['an unknown field', (item) => ({ ...item, extra: 1 }), /unknown field "extra"/],
  ['a missing field', ({ takeaway: _left, ...rest }) => rest, /takeaway/],
  ['must_cite of a fact that does not exist', (item) => void item.expected.must_cite.push('f_none'), /must_cite names "f_none", which is not a fact in the brief/],
  [
    'must_cite of a fact that no slide shows',
    (item) => {
      item.brief.facts.push({ id: 'f_unseen', statement: 'Unseen.', source: { kind: 'statement', by: 'Nobody' } });
      item.expected.must_cite.push('f_unseen');
    },
    /"f_unseen", which no slide shows/,
  ],
  ['a fact id used twice in the brief', (item) => void item.brief.facts.push(item.brief.facts[0]!), /"f_fix" is used more than once/],
  ['a fact cited twice in must_cite', (item) => void item.expected.must_cite.push('f_fix'), /names the fact "f_fix" more than once/],
  ['a slide that cites an unknown fact', (item) => void item.brief.slides.push({ kind: 'closing', heading: 'End', points: [{ text: 'x', fact_ids: ['f_none'] }] }), /cites "f_none"/],
  ['a required phrase that holds a forbidden one', (item) => void item.expected.must_not_say.push('Old  files'), /must_mention asks for "old files"/],
  ['a phrase with nothing to look for', (item) => void item.expected.must_not_say.push('…'), /letter or a digit/],
  ['a phrase asked for twice in one entry', (item) => void item.expected.must_mention[0]!.push('old files'), /names the phrase "old files" more than once/],
  ['a must_mention entry without a phrase', (item) => void item.expected.must_mention.push([]), /must_mention/],
  ['an alternative that holds a forbidden phrase', (item) => void item.expected.must_mention[0]!.push('all files import now'), /must_mention asks for "all files import now"/],
  ['no difficulty', ({ difficulty: _left, ...rest }) => rest, /difficulty/],
  ['an unknown purpose', (item) => ({ ...item, purpose: 'fun' }), /purpose/],
  ['a blank reason for a human reader', (item) => void (item.expected.needs_human_reader = ' '), /must not be blank/],
  ['a split that does not exist', (item) => ({ ...item, split: 'test' }), /split/],
  ['an id that is not the file name', (item) => void (item.id = 'other'), /its id is "other"/],
];

for (const [name, change, expected] of refusedCases) {
  test(`a case with ${name} is refused`, async () => {
    const evaluationCase = sampleCase('a');
    const changed = change(evaluationCase) ?? evaluationCase;
    const folder = await writeDataset(nextFolder(), sampleManifest(['a']), { a: changed });
    assert.match(await problemsOf(folder), expected);
  });
}

test('a number in a case that JavaScript would change is refused', async () => {
  const caseText = JSON.stringify(sampleCase('a')).replace('"statement":"Old files still crash."', '"statement":"Old.","value":0.12345678901234567890');
  const folder = await writeDataset(nextFolder(), sampleManifest(['a']), { a: caseText });
  assert.match(await problemsOf(folder), /0\.12345678901234567890 cannot be kept exactly/);
});

test('a family with cases in two splits is refused', async () => {
  const heldOut: EvaluationCase = { ...sampleCase('b'), split: 'held_out' };
  const folder = await writeDataset(nextFolder(), sampleManifest(['a', 'b']), { a: sampleCase('a'), b: heldOut });
  assert.match(await problemsOf(folder), /family "sample-family" has cases in two splits/);
});

test('every broken case is named, not only the first', async () => {
  const folder = await writeDataset(nextFolder(), sampleManifest(['a', 'b', 'c']), { a: '{', b: '[]' });
  const problems = await problemsOf(folder);
  assert.match(problems, /a\.json is not valid JSON/);
  assert.match(problems, /b\.json/);
  assert.match(problems, /c\.json \(ENOENT\)/);
});

test('a case file that the manifest does not name is refused, so no case is left out unnoticed', async () => {
  const folder = await writeDataset(nextFolder(), sampleManifest(['a']), { a: sampleCase('a'), forgotten: sampleCase('forgotten') });
  assert.match(await problemsOf(folder), /"forgotten\.json" is in the folder but not in dataset\.json/);
});

test('ids that repeat or lead out of the folder are refused', async () => {
  const repeated = await writeDataset(nextFolder(), sampleManifest(['a', 'a']), { a: sampleCase('a') });
  assert.match(await problemsOf(repeated), /names the case "a" more than once/);
  const outside = await writeDataset(nextFolder(), sampleManifest(['../a']), {});
  assert.match(await problemsOf(outside), /case_ids\.0/);
});

test('a case file that is a link or too large is refused', async () => {
  const folder = await writeDataset(nextFolder(), sampleManifest(['a', 'b']), { a: sampleCase('a') });
  await rename(join(folder, 'a.json'), join(scratch, 'elsewhere.json'));
  await symlink(join(scratch, 'elsewhere.json'), join(folder, 'a.json'));
  await writeFile(join(folder, 'b.json'), ' '.repeat(MAX_CASE_BYTES + 1));
  const problems = await problemsOf(folder);
  assert.match(problems, /a\.json \(ELOOP\)/);
  assert.match(problems, /b\.json is larger than/);
});

test('a folder that does not exist is refused', async () => {
  assert.match(await problemsOf(join(scratch, 'missing')), /dataset\.json \(ENOENT\)/);
});

test('hostile text in a refusal is escaped', async () => {
  const folder = await writeDataset(nextFolder(), sampleManifest(['a']), { a: { ...sampleCase('a'), [UNSAFE_TEXT]: 1 } });
  const problems = await problemsOf(folder);
  assert.equal(findUnsafeCharacter(problems), null);
  assert.match(problems, /\\u001b/);
});
