import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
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

test('every refusal to write the plan has a typed code', async () => {
  const deep: unknown = JSON.parse(`${'['.repeat(200_000)}${']'.repeat(200_000)}`);
  const tooDeep = planFileText({ ...EMPTY_PLAN, extra: deep });
  assert.equal(tooDeep.ok ? null : tooDeep.issue.code, 'plan_too_deep');

  const changed = await replacePlanFile(await folderWithPlan('new'), 'old', '{}');
  assert.equal(changed?.code, 'plan_changed');
  const noFolder = await replacePlanFile(join(scratch, 'none'), '{}', '{}');
  assert.equal(noFolder?.code, 'file_unwritable');
});
