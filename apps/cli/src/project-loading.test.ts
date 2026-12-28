// Only `project` and `job` may need the database driver: every other command must work where it is missing.
// Each command runs in a process of its own, in which nothing can load `pg`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { writeMarkerJob } from '../../media-executor/src/testing/marker-job.ts';

const MAIN_TS_PATH = fileURLToPath(new URL('./main.ts', import.meta.url));
const REFUSE_PG = `
  import { registerHooks } from 'node:module';
  registerHooks({
    resolve(name, context, next) {
      if (name === 'pg') throw new Error('pg was asked for');
      return next(name, context);
    },
  });`;

function runWithoutPg(argv: string[]) {
  const hook = `data:text/javascript,${encodeURIComponent(REFUSE_PG)}`;
  return spawnSync(process.execPath, ['--import', hook, MAIN_TS_PATH, ...argv], { env: { PATH: process.env.PATH }, encoding: 'utf8' });
}

test('the folder commands work when pg cannot be loaded', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-without-pg-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeMarkerJob(folder);
  for (const argv of [['inspect', folder], ['voice', folder, '--driver', 'silence']]) {
    const run = runWithoutPg(argv);
    assert.equal(run.status, 0, run.stderr);
  }
  const usage = runWithoutPg([]);
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /project create <folder>/);
  assert.match(usage.stderr, /job work/);
  // The proof that pg really is out of reach here.
  assert.match(runWithoutPg(['project', 'list']).stderr, /pg was asked for/);
  assert.match(runWithoutPg(['job', 'work']).stderr, /pg was asked for/);
});
