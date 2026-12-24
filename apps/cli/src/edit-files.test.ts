import assert from 'node:assert/strict';
import { chmod, link, mkdir, mkdtemp, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { planFileText, readOpsFile, readPlanFile, replacePlanFile } from './edit-files.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-edit-files-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

let folderCount = 0;
async function folderWithPlan(planText = '{}'): Promise<string> {
  folderCount += 1;
  const folder = join(scratch, `job-${folderCount}`);
  await mkdir(folder);
  await writeFile(join(folder, 'plan.json'), planText);
  return folder;
}

const EMPTY_PLAN = parseVideoPlan({ id: 'p', job_id: 'j', deck_id: 'd', scenes: [], total_duration: 0 });

test('every refusal to read a file has a typed code', async () => {
  const folder = await folderWithPlan('{');
  const tooLarge = join(folder, 'large.json');
  await writeFile(tooLarge, '');
  await truncate(tooLarge, 1_000_001);
  const cases: [string, string][] = [
    [join(folder, 'none.json'), 'file_missing'],
    [folder, 'file_unreadable'],
    [tooLarge, 'file_too_large'],
    [join(folder, 'plan.json'), 'file_invalid'],
  ];
  for (const [path, code] of cases) {
    const read = await readOpsFile(path);
    assert.equal(read.ok ? null : read.issue.code, code);
  }
});

test('a plan.json over 100 MB is refused by its size, not parsed', async () => {
  const folder = await folderWithPlan();
  await truncate(join(folder, 'plan.json'), 100_000_001);
  const read = await readPlanFile(folder);
  assert.deepEqual(read, { ok: false, issue: { code: 'file_too_large', message: `Cannot read plan: ${join(folder, 'plan.json')} is larger than 100 MB` } });
});

test('an ops file is read as strict UTF-8, with or without a byte-order mark', async () => {
  const path = join(await folderWithPlan(), 'ops.json');
  // 0xe9 is an accented e in Latin-1; alone it is not UTF-8.
  await writeFile(path, Buffer.from([0x22, 0x63, 0x61, 0x66, 0xe9, 0x22]));
  const latin1 = await readOpsFile(path);
  assert.deepEqual(latin1, { ok: false, issue: { code: 'file_not_utf8', message: `Cannot read ops: ${path} is not UTF-8 text; save it as UTF-8` } });

  await writeFile(path, '\ufeff{"base_revision": 0}');
  const withMark = await readOpsFile(path);
  assert.deepEqual(withMark.ok && withMark.value, { base_revision: 0 });
});

test('replacing plan.json keeps its permissions', async () => {
  const folder = await folderWithPlan('old');
  const path = join(folder, 'plan.json');
  for (const mode of [0o600, 0o664, 0o644]) {
    await chmod(path, mode);
    assert.equal(await replacePlanFile(folder, 'old', 'old'), null);
    assert.equal((await stat(path)).mode & 0o777, mode);
  }
});

test('plan.json is replaced by a rename, never written in place', async () => {
  const folder = await folderWithPlan('old');
  // A second name for the same file: it shows any write into the file, and keeps the old text
  // when the name plan.json moves to a new file.
  const secondName = join(folder, 'second-name');
  await link(join(folder, 'plan.json'), secondName);
  assert.equal(await replacePlanFile(folder, 'old', 'new'), null);
  assert.equal(await readFile(join(folder, 'plan.json'), 'utf8'), 'new');
  assert.equal(await readFile(secondName, 'utf8'), 'old');
});

test('every refusal to write the plan has a typed code', async () => {
  const deep: unknown = JSON.parse(`${'['.repeat(200_000)}${']'.repeat(200_000)}`);
  const tooDeep = planFileText({ ...EMPTY_PLAN, extra: deep });
  assert.equal(tooDeep.ok ? null : tooDeep.issue.code, 'plan_too_deep');

  const changed = await replacePlanFile(await folderWithPlan('new'), 'old', '{}');
  assert.equal(changed?.code, 'plan_changed');
  const noFolder = await replacePlanFile(join(scratch, 'none'), '{}', '{}');
  assert.equal(noFolder?.code, 'file_unwritable');
});
