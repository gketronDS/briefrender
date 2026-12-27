import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { findUnsafeCharacter, UNSAFE_TEXT } from '../../../packages/contracts/src/testing/unsafe-characters.ts';
import { sampleEvidence, samplePullRequest } from '../../orchestrator/sources/github/testing/sample-evidence.ts';
import { runCli } from './cli.ts';
import { DRAFT_USAGE_LINE } from './draft-command.ts';
import { EVIDENCE, HEAD_3, MERGE_3 } from './testing/facts-folder.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-draft-command-'));
after(() => rm(scratch, { recursive: true, force: true }));

let folderCount = 0;
async function jobFolder(evidence: unknown = EVIDENCE): Promise<string> {
  folderCount += 1;
  const folder = join(scratch, `job-${folderCount}`);
  await mkdir(folder);
  await writeFile(join(folder, 'repository-evidence.json'), JSON.stringify(evidence));
  return folder;
}

async function run(...argv: string[]) {
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const exitCode = await runCli(argv, io);
  return { exitCode, stdout, stderr };
}

test('a record becomes a brief, the brief becomes slides, and the record agrees with every fact', async () => {
  const folder = await jobFolder();
  const briefPath = join(folder, 'brief.json');
  const drafted = await run('draft', folder);
  assert.deepEqual([drafted.exitCode, drafted.stderr], [0, '']);
  assert.match(drafted.stdout, /^Brief: 5 slides, 5 facts, all from the repository's record\nWrote [^\n]+brief\.json\n[^\n]+\n$/);
  assert.equal((await run('brief', briefPath, '--out', folder)).exitCode, 0);
  const compared = await run('facts', folder);
  assert.match(compared.stdout, /\nFacts: 5 of 5 agree with the repository's record\. /);
  assert.equal(compared.exitCode, 0);
});

test('facts notices when the record has moved on since the draft', async () => {
  const folder = await jobFolder();
  await run('draft', folder);
  await run('brief', join(folder, 'brief.json'), '--out', folder);
  const later = sampleEvidence(EVIDENCE.pull_requests.map((each) => (each.number === 5 ? samplePullRequest(5, { head: each.head_commit, merge: 'd'.repeat(40) }) : each)));
  await writeFile(join(folder, 'repository-evidence.json'), JSON.stringify(later));
  const { exitCode, stdout } = await run('facts', folder);
  assert.equal(exitCode, 1);
  assert.ok(stdout.includes('f_count_merged: differs. The fact counts 1 pull request. The record also counts pull request 5.\n'), stdout);
  assert.ok(stdout.includes('f_count_open: differs. The fact counts 1 pull request. The record gives another state for pull request 5.\n'), stdout);
});

test('what to look at before a client sees the brief is printed', async () => {
  const revert = samplePullRequest(3, { head: HEAD_3, merge: MERGE_3, changes: { title: 'Revert "Add the export"' } });
  const { exitCode, stdout } = await run('draft', await jobFolder(sampleEvidence([revert])));
  assert.equal(exitCode, 0);
  assert.match(stdout, /\nLook at pull request 3: the title says that an earlier change was taken back\./);
});

test('a brief that was changed is kept, unless --replace is given', async () => {
  const folder = await jobFolder();
  const briefPath = join(folder, 'brief.json');
  await run('draft', folder);
  const drafted = await readFile(briefPath, 'utf8');
  assert.equal((await run('draft', folder)).exitCode, 0, 'the same text again is no loss');
  await writeFile(briefPath, 'my own words');
  const refused = await run('draft', folder);
  assert.equal(refused.exitCode, 1);
  assert.match(refused.stderr, /is already there and is different[^\n]+--replace[^\n]+Nothing was written\.\n$/);
  assert.equal(await readFile(briefPath, 'utf8'), 'my own words');
  assert.equal((await run('draft', folder, '--replace')).exitCode, 0);
  assert.equal(await readFile(briefPath, 'utf8'), drafted);
});

test('a record that is only a part, is empty or is missing gives no brief', async () => {
  const partial = { ...EVIDENCE, complete: false, incomplete_reason: 'request_limit', not_read: [9] };
  const cases: [folder: string, message: RegExp][] = [
    [await jobFolder(partial), /^Cannot make a brief: GitHub stopped this collection [^\n]+\n$/],
    [await jobFolder(sampleEvidence([])), /^Cannot make a brief: the record lists no pull request\. [^\n]+\n$/],
    [join(scratch, 'nowhere'), /it does not exist; the collect command writes it\.\n$/],
  ];
  for (const [folder, message] of cases) {
    const { exitCode, stdout, stderr } = await run('draft', folder);
    assert.deepEqual([exitCode, stdout], [1, '']);
    assert.match(stderr, message);
    assert.ok(!(await readdir(folder).catch(() => [] as string[])).includes('brief.json'));
  }
});

test('something at brief.json that cannot be read as a file is not written over', async () => {
  const folder = await jobFolder();
  await mkdir(join(folder, 'brief.json'));
  const { exitCode, stderr } = await run('draft', folder);
  assert.equal(exitCode, 1);
  assert.match(stderr, /is already there and is different/);
});

test('nothing is written through a link out of the folder', async () => {
  const folder = await jobFolder();
  const outsidePath = join(scratch, 'outside.json');
  await writeFile(outsidePath, 'not yours');
  await symlink(outsidePath, join(folder, 'brief.json'));
  const { exitCode, stderr } = await run('draft', folder, '--replace');
  assert.equal(exitCode, 1);
  assert.match(stderr, /is a link that leads outside the folder/);
  assert.equal(await readFile(outsidePath, 'utf8'), 'not yours');
});

test('hostile text in the record is neither printed nor written as it is', async () => {
  const changes = { title: `x${UNSAFE_TEXT}`, base_branch: UNSAFE_TEXT, reached_default_branch: false };
  const folder = await jobFolder(sampleEvidence([samplePullRequest(3, { head: HEAD_3, merge: MERGE_3, changes })]));
  const { exitCode, stdout } = await run('draft', folder);
  assert.equal(exitCode, 0);
  assert.equal(findUnsafeCharacter(stdout), null);
  assert.equal(findUnsafeCharacter(await readFile(join(folder, 'brief.json'), 'utf8')), null);
});

test('bad usage is exit 2', async () => {
  for (const argv of [[], [' '], ['a', 'b'], ['a', '--force']]) {
    assert.deepEqual(await run('draft', ...argv), { exitCode: 2, stdout: '', stderr: `${DRAFT_USAGE_LINE}\n` });
  }
});
