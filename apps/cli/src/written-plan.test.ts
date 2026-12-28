// Planning again must not replace what a person changed.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { planFingerprint } from '../../orchestrator/director/plan-fingerprint.ts';
import { readInputDeck } from '../../orchestrator/director/testing/reference-runs.ts';
import { runCheckCommand } from './check-command.ts';
import { runEditCommand } from './edit-command.ts';
import { runPlanCommand } from './plan-command.ts';
import { withPlanLock } from './plan-lock.ts';
import { whyNotReplacePlan, writtenPlansJson } from './written-plan.ts';

function capture() {
  const captured = { stdout: '', stderr: '' };
  const io = { stdout: { write: (text: string) => (captured.stdout += text) }, stderr: { write: (text: string) => (captured.stderr += text) } };
  return { io, captured };
}

const requests = { count: 0 };
const environment = {
  env: { ANTHROPIC_API_KEY: 'test-key-not-real', DO_NOT_TRACK: '1' },
  fetch: (async () => {
    requests.count += 1;
    return new Response('{}', { status: 400 });
  }) as typeof fetch,
};

async function plan(folder: string, ...flags: string[]) {
  const { io, captured } = capture();
  const exitCode = await runPlanCommand(['plan', folder, ...flags], io, environment);
  return { exitCode, ...captured };
}

async function plannedFolder(t: TestContext): Promise<{ folder: string; planPath: string }> {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-written-plan-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, 'deck.json'), JSON.stringify(await readInputDeck('charts')));
  assert.equal((await plan(folder, '--stand-in')).exitCode, 0);
  return { folder, planPath: join(folder, 'plan.json') };
}

async function editOutline(folder: string): Promise<void> {
  const opsPath = join(folder, 'ops.json');
  const current = parseVideoPlan(JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8')));
  const ops = [{ op: 'replace', path: '/outline', value: 'my own words' }];
  await writeFile(opsPath, JSON.stringify({ base_revision: current.revision, base_fingerprint: planFingerprint(current), ops }));
  const { io, captured } = capture();
  assert.equal(await runEditCommand([folder, '--ops', opsPath], io), 0, captured.stderr);
}

test('a plan that nobody changed is planned again without a question, also after a check or new spacing', async (t) => {
  const { folder, planPath } = await plannedFolder(t);
  assert.equal((await plan(folder, '--stand-in')).exitCode, 0);
  await runCheckCommand([folder], capture().io);
  const checked = JSON.parse(await readFile(planPath, 'utf8'));
  assert.ok(checked.fact_check);
  await writeFile(planPath, JSON.stringify(checked));
  const { exitCode, stderr } = await plan(folder, '--stand-in');
  assert.deepEqual([exitCode, stderr], [0, '']);
});

test('an edited plan is kept, whichever way the next plan would be made, and nothing is sent', async (t) => {
  const { folder, planPath } = await plannedFolder(t);
  await editOutline(folder);
  const edited = await readFile(planPath, 'utf8');

  const preview = await plan(folder, '--preview');
  assert.equal(preview.exitCode, 0);
  assert.match(preview.stderr, /was changed since it was planned\. Planning again would replace it\./);
  const digest = /^Digest: (\w+)$/m.exec(preview.stdout)?.[1] ?? '';
  for (const mode of [['--stand-in'], ['--confirm-cost', digest]]) {
    const { exitCode, stderr } = await plan(folder, ...mode);
    assert.equal(exitCode, 1);
    assert.match(stderr, /^\S+plan\.json was changed since it was planned\. .+--replace\. Nothing was sent or written\.\n$/);
  }
  assert.equal(await readFile(planPath, 'utf8'), edited);
  assert.equal(requests.count, 0);
});

test('--replace replaces an edited plan, and the new plan is known again', async (t) => {
  const { folder, planPath } = await plannedFolder(t);
  await editOutline(folder);
  const preview = await plan(folder, '--preview', '--replace');
  assert.equal(preview.stderr, '');
  // The printed command has to work as it is.
  assert.match(preview.stdout, /--confirm-cost \w{64} --replace$/m);
  assert.equal((await plan(folder, '--stand-in', '--replace')).exitCode, 0);
  assert.doesNotMatch(await readFile(planPath, 'utf8'), /my own words/);
  assert.equal((await plan(folder, '--stand-in')).exitCode, 0);
});

test('a change that a text editor saves during the run is kept', async (t) => {
  const { folder, planPath } = await plannedFolder(t);
  const { io, captured } = capture();
  // The command prints a line after each step, so this saves while it is at work.
  const saveInEditor = (text: string) => {
    if (text.startsWith('Done: ')) {
      const current = JSON.parse(readFileSync(planPath, 'utf8'));
      writeFileSync(planPath, JSON.stringify({ ...current, outline: 'my own words' }));
    }
  };
  const saveWhileRunning = { ...io, stdout: { write: saveInEditor } };
  assert.equal(await runPlanCommand(['plan', folder, '--stand-in'], saveWhileRunning, environment), 1);
  assert.match(captured.stderr, /That happened during this run, so the new plan was not written/);
  assert.match(await readFile(planPath, 'utf8'), /my own words/);
});

test('a run that stopped before it replaced the plan leaves an unchanged plan known', async (t) => {
  const { folder, planPath } = await plannedFolder(t);
  const earlier = await readFile(planPath, 'utf8');
  const next = { ...parseVideoPlan(JSON.parse(earlier)), outline: 'the next plan' };
  await writeFile(join(folder, 'plan-written.json'), JSON.stringify(await writtenPlansJson(folder, next)));
  assert.equal(await whyNotReplacePlan(folder), null);
  await writeFile(planPath, JSON.stringify(next));
  assert.equal(await whyNotReplacePlan(folder), null);
});

test('while another command works on a changed plan, the lock is what plan reports', async (t) => {
  const { folder } = await plannedFolder(t);
  await editOutline(folder);
  await withPlanLock(folder, async () => {
    assert.match((await plan(folder, '--stand-in')).stderr, /^Another command is changing plan\.json/);
    return null;
  });
});

test('a plan of unknown origin, or one that cannot be read, is kept', async (t) => {
  const { folder, planPath } = await plannedFolder(t);
  await rm(join(folder, 'plan-written.json'));
  assert.match((await plan(folder, '--stand-in')).stderr, /nothing shows whether you changed it/);
  await writeFile(planPath, 'half a file');
  assert.match((await plan(folder, '--stand-in')).stderr, /cannot be read, so it may hold changes of yours/);
  assert.equal(await readFile(planPath, 'utf8'), 'half a file');
});
