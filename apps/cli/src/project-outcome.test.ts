import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { planLockPath } from './plan-lock.ts';
import { reportOutcome, withJobFolder } from './project-outcome.ts';

const folder = await mkdtemp(join(tmpdir(), 'briefrender-outcome-'));
after(() => rm(folder, { recursive: true, force: true }));

test('only a committed request is called saved, and a silent database is not called "not saved"', () => {
  assert.equal(reportOutcome({ status: 'committed', value: 1, replayed: false }).status, 'committed');
  const unavailable = reportOutcome({ status: 'unavailable' });
  assert.ok(unavailable.status === 'refused');
  assert.equal(unavailable.refusal.message, 'The database cannot be reached, so nothing was saved now. If an earlier try ended without an answer, it is still not known whether that one was saved.');
  const unknown = reportOutcome({ status: 'unknown', mutationId: 'x' });
  assert.ok(unknown.status === 'unknown');
  assert.match(unknown.message, /it is not known whether this was saved/);
});

test('a folder is worked on by one command at a time', async () => {
  assert.deepEqual(await withJobFolder(folder, async () => ({ status: 'done' })), { status: 'done' });
  await writeFile(planLockPath(folder), '1\n');
  const refusal = await withJobFolder<object>(folder, () => assert.fail('it ran'));
  assert.equal((refusal as { refusal: { code: string } }).refusal.code, 'plan_locked');
});

test('a lock that cannot be removed is a warning beside the answer', async () => {
  const lockPath = planLockPath(folder);
  await rm(lockPath, { force: true });
  // A folder in its place cannot be removed as a file, as nothing can in a read-only folder.
  const replaceLock = async () => {
    await rm(lockPath);
    await mkdir(lockPath);
  };
  const result = await withJobFolder(folder, async () => {
    await replaceLock();
    return { status: 'done' };
  });
  await rm(lockPath, { recursive: true });
  assert.equal(result.status, 'done');
  assert.match(result.lockProblem ?? '', /plan\.json\.lock could not be removed \(\w+\); delete that file before the next command\.$/);
});

test('a folder that is not there is one sentence', async () => {
  const missing = join(folder, 'missing');
  const message = `Cannot open the job folder: ${missing} (ENOENT).`;
  assert.deepEqual(await withJobFolder(missing, async () => ({})), { status: 'refused', refusal: { code: 'file_missing', message } });
});
