import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readSourceMaterial } from '../../../packages/contracts/src/source-material.ts';
import { createFakeRepository } from '../../orchestrator/sources/github/testing/fake-repository.ts';
import type { FakeRepository } from '../../orchestrator/sources/github/testing/fake-repository.ts';
import { runReadCommand } from './read-command.ts';

const REPOSITORY = 'example-org/example-repo';

async function run(argv: string[], repository: FakeRepository = { files: { 'README.md': '# Kiln\n\nKiln fires pots.' } }) {
  const github = createFakeRepository(repository);
  const output = { stdout: '', stderr: '' };
  const io = { stdout: { write: (text: string) => (output.stdout += text) }, stderr: { write: (text: string) => (output.stderr += text) } };
  const exitCode = await runReadCommand(argv, io, { env: {}, fetch: github.fetch });
  return { exitCode, ...output, requests: github.requests };
}

const newFolder = () => mkdtemp(join(tmpdir(), 'read-command-'));

test('writes source.json and says what was found and what was not', async () => {
  const folder = join(await newFolder(), 'job');
  const { exitCode, stdout, stderr } = await run(['github', REPOSITORY, '--out', folder]);
  assert.equal(stderr, '');
  assert.equal(exitCode, 0);
  assert.equal(readSourceMaterial(await readFile(join(folder, 'source.json'))).status, 'valid');
  assert.match(stdout, /what it does: 1, who it is for: 0/);
  assert.match(stdout, /Licence: none found/);
  assert.match(stdout, /Nothing in the files that were read seems to say who it is for/);
});

test('bad usage sends nothing', async () => {
  const folder = await newFolder();
  for (const argv of [[], ['github', REPOSITORY], ['gitlab', REPOSITORY, '--out', folder], ['github', REPOSITORY, '--out', ' '], ['github', REPOSITORY, '--out', folder, '--path', ''], ['github', 'a/b/c', '--out', folder]]) {
    const { exitCode, requests } = await run(argv);
    assert.equal(exitCode, 2);
    assert.equal(requests.length, 0);
  }
});

test('a refusal is one sentence and leaves no file', async () => {
  const folder = await newFolder();
  const { exitCode, stderr } = await run(['github', REPOSITORY, '--out', folder, '--ref', 'gone']);
  assert.equal(exitCode, 1);
  assert.equal(stderr, 'example-org/example-repo has no branch, tag or commit with that name that can be read.\n');
  assert.deepEqual(await readdir(folder), []);
});

test('does not write through a link that leads out of the folder, and sends nothing', async () => {
  const folder = await newFolder();
  await symlink(join(await newFolder(), 'elsewhere.json'), join(folder, 'source.json'));
  const { exitCode, requests } = await run(['github', REPOSITORY, '--out', folder]);
  assert.equal(exitCode, 1);
  assert.equal(requests.length, 0);
});
