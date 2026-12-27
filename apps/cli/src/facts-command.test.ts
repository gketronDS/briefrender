import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { FactSource } from '../../../packages/contracts/src/brief.ts';
import { FactsRecordCheckSchema } from '../../../packages/contracts/src/facts-record-check.ts';
import { sampleEvidence, samplePullRequest } from '../../orchestrator/sources/github/testing/sample-evidence.ts';
import { FACTS_USAGE_LINE, runFactsCommand } from './facts-command.ts';
import { EVIDENCE, deckWithFacts, HEAD_3, writeFactsFolder } from './testing/facts-folder.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-facts-command-'));
after(() => rm(scratch, { recursive: true, force: true }));

const AGREES: FactSource = { kind: 'pull_request', number: 3, state: 'merged', head_sha: HEAD_3 };
const DIFFERS: FactSource = { kind: 'pull_request', number: 5, state: 'merged', head_sha: 'ccccccc5' };
const CONSISTENT: FactSource = { kind: 'git_commit', sha: 'bbbbbbb' };
const PERSON: FactSource = { kind: 'statement', by: 'A. Person' };

const RECORD_LINE = 'The record was collected on 24 December 2026 at 07:12 UTC and covers pull requests from 21 to 24 December 2026.';
const AGREES_LINE = 'agrees. The record says pull request 3 was merged, with the same head commit (aaaaaaa30000). Merged on 22 December; its 1 check passed at the merged commit.';

let folderCount = 0;
async function factsFolder(sources: FactSource[], evidence: unknown = EVIDENCE): Promise<string> {
  folderCount += 1;
  const folder = join(scratch, `job-${folderCount}`);
  await writeFactsFolder(folder, deckWithFacts(sources), evidence);
  return folder;
}

async function run(argv: string[]) {
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const exitCode = await runFactsCommand(argv, io);
  return { exitCode, stdout, stderr };
}

test('exits 0 when a fact agrees and none differs, and ends with the result', async () => {
  const folder = await factsFolder([PERSON, AGREES]);
  const { exitCode, stdout, stderr } = await run([folder]);
  assert.deepEqual(stdout.split('\n'), [
    'f_0: not compared. A person said so ("A. Person"); the record cannot confirm that.',
    `f_1: ${AGREES_LINE}`,
    `Wrote ${join(folder, 'facts-check.json')}`,
    `Facts: 1 of 2 agrees with the repository's record. 1 was not compared (1 cites a person). ${RECORD_LINE}`,
    '',
  ]);
  assert.equal(stderr, '');
  assert.equal(exitCode, 0);
});

test('the result counts a merge that is not in the default branch when only a commit of it is cited', async () => {
  const merge = 'd'.repeat(40);
  const evidence = sampleEvidence([samplePullRequest(3, { head: HEAD_3, merge, changes: { base_branch: 'part-1', reached_default_branch: false } })]);
  const { stdout } = await run([await factsFolder([{ kind: 'git_commit', sha: merge }], evidence)]);
  assert.ok(stdout.includes(' 1 merged pull request has a merge commit that is not in main, or not known to be. '), stdout);
});

test('exits 0 when a fact is only consistent', async () => {
  assert.equal((await run([await factsFolder([CONSISTENT])])).exitCode, 0);
});

test('exits 1 when a fact differs, with the facts that differ last on the screen', async () => {
  const folder = await factsFolder([DIFFERS, AGREES]);
  const { exitCode, stdout } = await run([folder]);
  assert.deepEqual(stdout.split('\n'), [
    `f_1: ${AGREES_LINE}`,
    `Wrote ${join(folder, 'facts-check.json')}`,
    `Facts: not confirmed. 1 of 2 differs from the repository's record. 1 agrees with it. ${RECORD_LINE}`,
    'f_0: differs. The fact says pull request 5 was merged, and the record says it was open.',
    '',
  ]);
  assert.equal(exitCode, 1);
});

test('exits 1 when the record does not list a cited pull request, and says how to collect it', async () => {
  const unlisted: FactSource = { ...AGREES, number: 412 };
  const folder = await factsFolder([unlisted, DIFFERS, AGREES]);
  const { exitCode, stdout } = await run([folder]);
  assert.deepEqual(stdout.split('\n').slice(3), [
    `Facts: not confirmed. 1 of 3 differs from the repository's record. 1 cites a pull request that it does not list. 1 agrees with it. ${RECORD_LINE}`,
    `To collect every pull request the facts lean on, run: npm run cli -- collect github example-org/example-repo --out ${folder} --pulls 3,5,412`,
    'f_1: differs. The fact says pull request 5 was merged, and the record says it was open.',
    '',
  ]);
  assert.equal(exitCode, 1);
  // Without a difference the command is the last thing on the screen.
  const withoutDifference = await run([await factsFolder([unlisted, AGREES])]);
  assert.match(withoutDifference.stdout, / --pulls 3,412\n$/);
  assert.equal(withoutDifference.exitCode, 1);
});

test('the command to collect keeps the pull requests whose commits the facts cite', async () => {
  // Pull request 7 failed its checks, and only its commit is cited; 9 is known by a git_commit.
  const failed = 'd'.repeat(40);
  const evidence = sampleEvidence([
    samplePullRequest(7, { head: failed, atHead: ['failure'] }), samplePullRequest(8, { head: HEAD_3 }), samplePullRequest(9, { head: 'e'.repeat(40) }),
  ]);
  const sources: FactSource[] = [
    { kind: 'test_run', command: 'npm test', passed: 5, failed: 0, commit: failed },
    { ...AGREES, number: 412 },
    { kind: 'git_commit', sha: 'eeeeeee' },
    { kind: 'git_commit', sha: failed },
  ];
  const { exitCode, stdout } = await run([await factsFolder(sources, evidence)]);
  assert.match(stdout, / --pulls 7,9,412\nf_0: differs\. [^\n]+\n$/);
  assert.equal(exitCode, 1);
});

test('exits 1 when the commit id of a pull request fact is too short, whatever else agrees', async () => {
  const evidence = sampleEvidence([samplePullRequest(3, { head: HEAD_3 }), samplePullRequest(5, { head: 'aaaaaaa5'.padEnd(40, '0') })]);
  const open: FactSource = { kind: 'pull_request', number: 3, state: 'open', head_sha: HEAD_3 };
  const { exitCode, stdout } = await run([await factsFolder([open, { ...open, head_sha: 'aaaaaaa' }], evidence)]);
  assert.ok(stdout.includes('f_1: not compared. The commit id aaaaaaa is too short: it begins more than one commit in the record; write more of its digits.\n'), stdout);
  assert.ok(stdout.includes('\nFacts: not confirmed. 1 of 2 cites a pull request that could not be compared '), stdout);
  assert.equal(exitCode, 1);
});

test('exits 0 when only a commit is unknown to the record', async () => {
  const unknown = '1234567';
  const sources: FactSource[] = [AGREES, { kind: 'git_commit', sha: unknown }, { kind: 'test_run', command: 'npm test', passed: 1, failed: 0, commit: unknown }];
  const { exitCode, stdout } = await run([await factsFolder(sources)]);
  assert.equal(exitCode, 0);
  assert.doesNotMatch(stdout, /collect github/);
});

test('exits 1 when nothing was compared', async () => {
  const { exitCode, stdout } = await run([await factsFolder([PERSON])]);
  assert.ok(stdout.includes('Facts: Nothing was compared, so this is not a confirmation.'), stdout);
  assert.equal(exitCode, 1);
});

test('writes what it found, and which files it compared', async () => {
  // A newer collector may add fields. They are not copied into the result.
  const evidence = { ...EVIDENCE, selection: { ...EVIDENCE.selection, extra: 1 }, repository: { ...EVIDENCE.repository, extra: 1 } };
  const folder = await factsFolder([AGREES, PERSON], evidence);
  await run([folder]);
  const written = JSON.parse(await readFile(join(folder, 'facts-check.json'), 'utf8'));
  assert.deepEqual(FactsRecordCheckSchema.parse(written), written);
  const deckSha256 = createHash('sha256').update(await readFile(join(folder, 'deck.json'))).digest('hex');
  assert.deepEqual(written.fact_record, { brief_sha256: 'a'.repeat(64), deck_sha256: deckSha256 });
  const { repository, collected_at, selection, complete } = EVIDENCE;
  assert.deepEqual(written.evidence, { repository, collected_at, selection, complete });
  assert.deepEqual(written.facts.map((fact: { outcome: string }) => fact.outcome), ['agrees', 'not_compared']);
  assert.equal(written.facts[0].pull_request.assessment, 'delivered_and_checked');
  assert.deepEqual(await readdir(folder), ['deck.json', 'facts-check.json', 'repository-evidence.json']);
});

test('a file that cannot be used is one sentence, and an earlier result stays as it was', async () => {
  const folder = await factsFolder([AGREES], '{');
  const evidencePath = join(folder, 'repository-evidence.json');
  const message = `Cannot read ${evidencePath}: it is not a repository evidence file (not valid JSON).\n`;
  assert.deepEqual(await run([folder]), { exitCode: 1, stdout: '', stderr: message });
  assert.deepEqual(await readdir(folder), ['deck.json', 'repository-evidence.json']);
  await writeFile(join(folder, 'facts-check.json'), 'earlier');
  await run([folder]);
  assert.equal(await readFile(join(folder, 'facts-check.json'), 'utf8'), 'earlier');
});

test('refuses to write through a link out of the folder, or over a folder', async () => {
  const folder = await factsFolder([AGREES]);
  const outputPath = join(folder, 'facts-check.json');
  const outsidePath = join(scratch, 'outside.json');
  await writeFile(outsidePath, 'not yours');
  await symlink(outsidePath, outputPath);
  const refusal = `Cannot write output: ${outputPath} is a link that leads outside the folder, or nowhere; remove that link and run again. Nothing was written.\n`;
  assert.deepEqual(await run([folder]), { exitCode: 1, stdout: '', stderr: refusal });
  assert.equal(await readFile(outsidePath, 'utf8'), 'not yours');
  await rm(outputPath);
  await mkdir(outputPath);
  assert.deepEqual(await run([folder]), { exitCode: 1, stdout: '', stderr: `Cannot write output: ${outputPath} (EISDIR)\n` });
});

test('exits 2 for bad usage', async () => {
  for (const argv of [[], ['  '], ['a', 'b'], ['a', '--strict']]) {
    assert.deepEqual(await run(argv), { exitCode: 2, stdout: '', stderr: `${FACTS_USAGE_LINE}\n` });
  }
});
