import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { sampleEvidence, samplePullRequest } from '../../orchestrator/sources/github/testing/sample-evidence.ts';
import { readFactsInputs } from './facts-files.ts';
import { EVIDENCE, factRecord, HEAD_3, writeFactsFolder } from './testing/facts-folder.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-facts-files-'));
after(() => rm(scratch, { recursive: true, force: true }));

let folderCount = 0;
function newFolder(): string {
  folderCount += 1;
  return join(scratch, `job-${folderCount}`);
}

const RECORD = factRecord([{ kind: 'statement', by: 'A. Person' }]);
const FACTS_FILE = 'deck-facts.json';
const EVIDENCE_FILE = 'repository-evidence.json';

test('reads both files', async () => {
  const folder = newFolder();
  await writeFactsFolder(folder, RECORD);
  assert.deepEqual(await readFactsInputs(folder), { deckFacts: RECORD, evidence: EVIDENCE });
});

// One MB is a million bytes, as in the refusals of the other commands.
const blanks = (megabytes: number) => ' '.repeat(megabytes * 1_000_000);
const [fact] = RECORD.facts;
const [first] = EVIDENCE.pull_requests;
const deeplyNested = '['.repeat(100_000) + ']'.repeat(100_000);
// The contract compares the two lists of checks as text when a merge made no commit of its own.
const sameCommit = sampleEvidence([samplePullRequest(3, { head: HEAD_3, merge: HEAD_3 })]);
const nestedChecks = JSON.stringify(sameCommit).replaceAll('"runs":', `"x":${deeplyNested},"runs":`);

const refusals: [name: string, record: unknown, evidence: unknown, file: string, code: string, problem: string][] = [
  ['a fact record over 2 MB', blanks(2) + JSON.stringify(RECORD), EVIDENCE, FACTS_FILE, 'file_too_large', 'it is larger than 2 MB.'],
  ['a repository record over 20 MB', RECORD, blanks(20) + JSON.stringify(EVIDENCE), EVIDENCE_FILE, 'file_too_large', 'it is larger than 20 MB.'],
  ['a fact record that is not JSON', '{', EVIDENCE, FACTS_FILE, 'file_invalid', 'it is not a fact record (not valid JSON).'],
  ['a fact record in another format', { ...RECORD, format: 'x/1' }, EVIDENCE, FACTS_FILE, 'file_invalid', 'it is not a fact record (format: Invalid input: expected \\"briefrender-deck-facts/1\\").'],
  ['the same fact id twice', { ...RECORD, facts: [fact, fact] }, EVIDENCE, FACTS_FILE, 'file_invalid', 'it defines the fact "f_0" more than once.'],
  ['a repository record that is not JSON', RECORD, '{', EVIDENCE_FILE, 'file_invalid', 'it is not a repository evidence file (not valid JSON).'],
  [
    'the same pull request twice', RECORD, { ...EVIDENCE, pull_requests: [first, first] }, EVIDENCE_FILE, 'file_invalid',
    'this is not a repository evidence file that this version can use (its field "pull_requests.1.number": must be sorted, each number once); collect it again.',
  ],
  ['a repository record nested 100,000 deep', RECORD, nestedChecks, EVIDENCE_FILE, 'file_invalid', 'it is not a repository evidence file (Maximum call stack size exceeded).'],
];

for (const [name, record, evidence, file, code, problem] of refusals) {
  test(`refuses ${name}`, async () => {
    const folder = newFolder();
    await writeFactsFolder(folder, record, evidence);
    assert.deepEqual(await readFactsInputs(folder), { issue: { code, message: `Cannot read ${join(folder, file)}: ${problem}` } });
  });
}

test('refuses a file that is missing, or is not a file', async () => {
  const missing = { [FACTS_FILE]: 'the deck command writes it', [EVIDENCE_FILE]: 'the collect command writes it' };
  for (const [file, hint] of Object.entries(missing)) {
    const folder = newFolder();
    await writeFactsFolder(folder, RECORD);
    const path = join(folder, file);
    await rm(path);
    assert.deepEqual(await readFactsInputs(folder), { issue: { code: 'file_unreadable', message: `Cannot read ${path}: it does not exist; ${hint}.` } });
    await mkdir(path);
    assert.deepEqual(await readFactsInputs(folder), { issue: { code: 'file_unreadable', message: `Cannot read ${path}: it is not an ordinary file.` } });
  }
});
