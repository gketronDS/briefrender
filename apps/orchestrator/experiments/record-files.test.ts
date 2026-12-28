import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { compareCommand } from './compare-command.ts';
import { withReviews } from './person-review.ts';
import type { PersonReview, ReviewedRun } from './person-review.ts';
import { readRunRecord, saveRunRecord, sha256Of } from './record-files.ts';
import type { RunRecord } from './run-record.ts';
import { changeMarks, sampleRun, writeSampleArtifact } from './testing/sample-run.ts';

const results = await mkdtemp(join(tmpdir(), 'briefrender-runs-'));
after(() => rm(results, { recursive: true, force: true }));

async function saved(record: RunRecord): Promise<string> {
  await writeSampleArtifact(results, record);
  return saveRunRecord(results, record);
}

function reviewOf(record: RunRecord, marks: Partial<PersonReview['marks'][number]>[], recordSha256 = 'a'.repeat(64)): PersonReview {
  const mark = { case_id: 'case-1', attempt: 1, claim_id: 'json_default', outcome: 'not_met' as const, comment: 'Too vague.', correction: null, video_seconds: 12.5 };
  return { schema_version: 1, run_id: record.run_id, record_sha256: recordSha256, reviewer: 'owner', reviewed_at: '2026-12-27T13:00:00Z', was_blind: true, marks: marks.map((changes) => ({ ...mark, ...changes })) };
}

function reviewed(record: RunRecord, reviews: PersonReview[]): ReviewedRun {
  const result = withReviews(record, reviews);
  assert.ok('record' in result, JSON.stringify(result));
  return result;
}

test('a record is written once and read back, and any change to it or its files is noticed', async () => {
  const record = sampleRun('baseline');
  await assert.rejects(saveRunRecord(results, record), /files\/plan.json is missing/);
  const folder = await saved(record);
  await assert.rejects(saveRunRecord(results, record), /EEXIST/);
  const reading = await readRunRecord(folder);
  assert.deepEqual(reading.status === 'read' && reading.record, record);

  await appendFile(join(folder, 'files/plan.json'), ' ');
  assert.match(JSON.stringify(await readRunRecord(folder)), /not the file that the run made/);
  await appendFile(join(folder, 'record.json'), ' ');
  assert.match(JSON.stringify(await readRunRecord(folder)), /changed after it was written/);
});

test('the changes that were not committed have to be there too', async () => {
  const record = sampleRun('baseline');
  record.version_tested.uncommitted_changes = { path: 'files/changes.diff', sha256: 'a'.repeat(64) };
  await assert.rejects(saved(record), /changes.diff is missing/);
});

test('a record with a right fingerprint and a wrong shape is refused', async () => {
  const folder = join(results, 'made-by-hand');
  await mkdir(folder);
  await writeFile(join(folder, 'record.json'), '{}');
  await writeFile(join(folder, 'record.sha256'), sha256Of('{}'));
  assert.match(JSON.stringify(await readRunRecord(folder)), /is not valid/);
});

test('a mark by a person overrules the automatic one, and the record stays as it was', () => {
  const record = sampleRun('baseline');
  changeMarks(record, 'case-1', [2, 3], 'json_default', { outcome: 'not_met' });
  changeMarks(record, 'case-2', [1], 'json_default', { outcome: 'undecided' });
  const before = structuredClone(record);
  const result = reviewed(record, [reviewOf(record, [{}, { attempt: 2 }, { attempt: 3, outcome: 'met' }, { case_id: 'case-2', outcome: 'met' }])]);
  assert.deepEqual(record, before);
  assert.equal(result.record.attempts[0]?.marks[0]?.evaluator, 'person');
  assert.deepEqual(result.record.attempts.slice(0, 4).map((attempt) => attempt.marks[0]?.outcome), ['not_met', 'not_met', 'met', 'met']);
  assert.deepEqual(result.disagreements.map((item) => `${item.attempt} ${item.automatic} ${item.person}`), ['1 met not_met', '3 not_met met']);
  const { wrong, wrongFlagged, right, rightFlagged, notLooked } = result.evaluatorQuality['claim_words']!;
  assert.deepEqual({ wrong, wrongFlagged, right, rightFlagged, notLooked }, { wrong: 2, wrongFlagged: 1, right: 2, rightFlagged: 1, notLooked: 1 });
});

test('the opinions of a judge that may not decide yet are compared with people', () => {
  const record = sampleRun('baseline');
  changeMarks(record, 'case-1', [1, 2], 'json_default', { outcome: 'undecided', opinion: 'met' });
  changeMarks(record, 'case-1', [3], 'json_default', { outcome: 'undecided', evaluator: null });
  const result = reviewed(record, [reviewOf(record, [{}, { attempt: 2, outcome: 'met' }, { attempt: 3 }])]);
  assert.deepEqual(result.disagreements.map((item) => `${item.attempt} ${item.automatic} ${item.person}`), ['1 met not_met']);
  assert.deepEqual([result.evaluatorQuality['claim_words']?.wrong, result.evaluatorQuality['claim_words']?.notLooked], [1, 0]);
});

test('marks by people who saw the other marks count, but do not vouch for an evaluator', () => {
  const record = sampleRun('baseline');
  const result = reviewed(record, [{ ...reviewOf(record, [{}]), was_blind: false }]);
  assert.equal(result.record.attempts[0]?.marks[0]?.outcome, 'not_met');
  assert.deepEqual(result.evaluatorQuality, {});
});

test('two people who differ leave a mark open, and a mark for nothing is refused', () => {
  const record = sampleRun('baseline');
  const result = reviewed(record, [reviewOf(record, [{}]), reviewOf(record, [{ outcome: 'met' }])]);
  assert.equal(result.record.attempts[0]?.marks[0]?.outcome, 'undecided');
  assert.deepEqual(result.evaluatorQuality, {});
  assert.match(JSON.stringify(withReviews(record, [reviewOf(record, [{ claim_id: 'nothing' }])])), /does not hold: case-1 1 nothing/);
});

test('the command compares two saved runs, with the reviews beside them', async () => {
  const records = [sampleRun('baseline'), sampleRun('candidate')];
  const folders = [await saved(records[0]!), await saved(records[1]!)];
  assert.equal((await compareCommand([folders[0]!])).exitCode, 2);
  assert.equal((await compareCommand(folders.toReversed())).exitCode, 1);
  const unread = await compareCommand(folders);
  assert.equal(unread.exitCode, 0);
  assert.match(unread.lines.join('\n'), /about the same[^]*People have not marked anything in the baseline run/);

  const reading = await readRunRecord(folders[1]!);
  assert.ok(reading.status === 'read');
  await mkdir(join(folders[1]!, 'reviews'));
  const reviewPath = join(folders[1]!, 'reviews', 'owner.json');
  await writeFile(reviewPath, JSON.stringify(reviewOf(records[1]!, [{ claim_id: 'csv_default' }], reading.sha256)));
  const text = (await compareCommand(folders)).lines.join('\n');
  assert.match(text, /^Blocked/m);
  assert.match(text, /case-1 attempt 1, csv_default: claim_words says met, a person says not met/);

  const refusal = async (marks: Parameters<typeof reviewOf>[1]) => {
    await writeFile(reviewPath, JSON.stringify(reviewOf(records[1]!, marks, reading.sha256)));
    return (await compareCommand(folders)).lines.join();
  };
  assert.match(await refusal([{}, { outcome: 'met' }]), /marks something twice/);
  assert.match(await refusal([{ claim_id: 'x\u001b[2J' }]), /x\\u001b\[2J/);
  await writeFile(reviewPath, '{}');
  assert.match((await compareCommand(folders)).lines.join(), /is not valid/);
  await rename(reviewPath, `${reviewPath}.txt`);
  assert.match((await compareCommand(folders)).lines.join(), /is not a .json file/);
  await rm(`${reviewPath}.txt`);
  await writeFile(reviewPath, JSON.stringify(reviewOf(records[1]!, [{}])));
  assert.match((await compareCommand(folders)).lines.join(), /is about another run/);
});
