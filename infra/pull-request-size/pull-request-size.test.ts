import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { measureSize, readNumstat } from './pull-request-size.ts';

const SCRIPT = fileURLToPath(new URL('./pull-request-size.ts', import.meta.url));

test('added and deleted lines both count, in every kind of file', () => {
  const files = readNumstat('120\t30\tsrc/a.ts\n50\t0\tpackage-lock.json\n');
  assert.deepEqual(measureSize(files), {
    isOverLimit: false,
    headline: 'Changed lines: 200, within the limit of 200',
  });
});

test('a binary file has no lines, so the headline says it was not counted', () => {
  const size = measureSize(readNumstat('-\t-\tpicture.png\n1\t0\ta.ts\n'));
  assert.equal(size.headline, 'Changed lines: 1, within the limit of 200 (binary files not counted: 1)');
});

test('output that is not a numstat stops the check instead of counting as zero', () => {
  assert.throws(() => readNumstat('fatal: something\n'), /could not read/i);
});

test('the command compares a merge commit with the branch it merges into', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-size-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: folder });
  const commitFile = async (name: string, lines: number) => {
    await writeFile(join(folder, name), 'line\n'.repeat(lines));
    git('add', name);
    git('commit', '-qm', name);
  };
  git('init', '-qb', 'main');
  await commitFile('start.txt', 1);
  git('checkout', '-qb', 'change');
  git('mv', 'start.txt', 'moved.txt'); // A moved file has no changed lines.
  await commitFile('change.txt', 201);
  git('checkout', '-q', 'main');
  await commitFile('someone-elses-work.txt', 900);
  git('merge', '-q', '--no-edit', 'change');

  const outputFile = join(folder, 'output');
  const summaryFile = join(folder, 'summary');
  const env = { ...process.env, GITHUB_OUTPUT: outputFile, GITHUB_STEP_SUMMARY: summaryFile };
  const run = spawnSync(process.execPath, [SCRIPT], { cwd: folder, env, encoding: 'utf8' });

  // Over the limit is a warning, so the command still succeeds.
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^::warning title=Large pull request::Changed lines: 201, over the limit of 200/m);
  assert.equal(await readFile(outputFile, 'utf8'), 'over_limit=true\nheadline=Changed lines: 201, over the limit of 200\n');
  const summary = await readFile(summaryFile, 'utf8');
  assert.match(summary, /201 {2}change\.txt/);
  assert.doesNotMatch(summary, /someone-elses-work/);
});
