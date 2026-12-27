// Which version of the code ran, read from small repositories made for each test.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { findCodeVersion } from './code-version.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-code-version-'));
after(() => rm(scratch, { recursive: true, force: true }));

function git(folder: string, ...args: string[]): string {
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'];
  const env = { PATH: process.env.PATH, HOME: scratch, GIT_CONFIG_NOSYSTEM: '1' };
  return execFileSync('git', [...identity, ...args], { cwd: folder, env, encoding: 'utf8', stdio: 'pipe' }).trim();
}

// A repository with one commit, and that commit's hash.
async function newRepository(name: string): Promise<{ folder: string; commit: string }> {
  const folder = join(scratch, name);
  await mkdir(folder);
  git(folder, 'init', '--initial-branch', 'secret-branch');
  await writeFile(join(folder, 'code.ts'), `// ${name}\n`);
  git(folder, 'add', 'code.ts');
  git(folder, 'commit', '--message', name);
  return { folder, commit: git(folder, 'rev-parse', 'HEAD') };
}

test('the version is the commit alone, and says when a tracked file was changed', async () => {
  const { folder, commit } = await newRepository('plain');
  git(folder, 'tag', 'secret-tag');
  assert.match(commit, /^[0-9a-f]{40}$/);
  assert.equal(await findCodeVersion(folder), commit);
  // For example a job folder or notes: not part of the program.
  await writeFile(join(folder, 'untracked.txt'), 'x');
  assert.equal(await findCodeVersion(folder), commit);
  await writeFile(join(folder, 'code.ts'), '// changed\n');
  assert.equal(await findCodeVersion(folder), `${commit}-changed`);
  git(folder, 'add', 'code.ts');
  assert.equal(await findCodeVersion(folder), `${commit}-changed`);
});

test('a worktree, where .git is a file, has the version of its own commit', async () => {
  const { folder, commit } = await newRepository('main-copy');
  const worktree = join(scratch, 'worktree');
  git(folder, 'worktree', 'add', worktree);
  await writeFile(join(folder, 'code.ts'), '// changed in the other copy\n');
  assert.equal(await findCodeVersion(worktree), commit);
});

test('the environment cannot name another repository', async (t) => {
  const { folder, commit } = await newRepository('ours');
  const other = await newRepository('other');
  const variables = { GIT_DIR: join(other.folder, '.git'), GIT_WORK_TREE: other.folder, GIT_INDEX_FILE: join(other.folder, '.git', 'index'), HOME: other.folder };
  const before = Object.fromEntries(Object.keys(variables).map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  Object.assign(process.env, variables);
  assert.equal(await findCodeVersion(folder), commit);
});

test('no version is known for a copy without .git, also inside another repository, or before the first commit', async () => {
  const { folder } = await newRepository('around');
  const download = join(folder, 'download');
  await mkdir(download);
  assert.equal(await findCodeVersion(download), null);

  const empty = join(scratch, 'empty');
  await mkdir(empty);
  git(empty, 'init');
  assert.equal(await findCodeVersion(empty), null);

  const damaged = join(scratch, 'damaged');
  await mkdir(damaged);
  await writeFile(join(damaged, '.git'), 'gitdir: /nowhere\n');
  assert.equal(await findCodeVersion(damaged), null);
});

test('without git, or with one that hangs, no version is known and little time is lost', async (t) => {
  const { folder } = await newRepository('no-git');
  const programs = join(scratch, 'programs');
  await mkdir(programs);
  const pathBefore = process.env.PATH;
  t.after(() => {
    process.env.PATH = pathBefore;
  });
  process.env.PATH = programs;
  assert.equal(await findCodeVersion(folder), null);

  await writeFile(join(programs, 'git'), '#!/bin/sh\nexec /bin/sleep 30\n');
  await chmod(join(programs, 'git'), 0o755);
  const startedAt = Date.now();
  assert.equal(await findCodeVersion(folder), null);
  assert.ok(Date.now() - startedAt < 5_000);

  // The same when git has ended and a program it started still holds its output.
  await writeFile(join(programs, 'git'), '#!/bin/sh\n/bin/sleep 20 &\n');
  const startedAgainAt = Date.now();
  assert.equal(await findCodeVersion(folder), null);
  assert.ok(Date.now() - startedAgainAt < 5_000);
});
