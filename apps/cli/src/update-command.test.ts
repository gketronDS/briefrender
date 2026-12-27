import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Brief } from '../../../packages/contracts/src/brief.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { deckJsonText } from '../../media-executor/src/brief-deck/make-deck.ts';
import { readInputDeck, readReferenceRun } from '../../orchestrator/director/testing/reference-runs.ts';
import { changedBrief, deckOf, planOf, sampleBrief, setFirstPoint } from '../../orchestrator/update/testing/sample-job.ts';
import type { CliIo } from './cli.ts';
import { withPlanLock } from './plan-lock.ts';
import { UPDATE_USAGE_LINE, parseUpdateArguments, runUpdateCommand } from './update-command.ts';
import { updateFolder } from './update-folder.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-update-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

const deck = deckOf(sampleBrief());
const deckText = deckJsonText(deck);
const planText = JSON.stringify(await planOf(deck));
const newCount = changedBrief((brief) => {
  setFirstPoint(brief, 'All 324 checkout tests pass');
  brief.facts[0] = { ...(brief.facts[0] as Brief['facts'][number]), value: 324 };
});
// Its chart value has no single place in the words, so a person must write them.
const newChart = changedBrief((brief) => {
  brief.slides[2] = { kind: 'chart', heading: 'Lookup time', chart: { categories: ['Before', 'After'], values: [480, 80], unit: 'ms', fact_ids: ['f_latency'] } };
});

interface Job {
  folder: string;
  briefPath: string;
}

let jobCount = 0;
// A job folder, and next to it the new brief.
async function newJob(brief: Brief, files: { deck?: string; plan?: string } = {}): Promise<Job> {
  jobCount += 1;
  const folder = join(scratch, `job-${jobCount}`);
  const briefPath = join(scratch, `brief-${jobCount}.json`);
  await mkdir(folder);
  await writeFile(join(folder, 'deck.json'), files.deck ?? deckText);
  await writeFile(join(folder, 'plan.json'), files.plan ?? planText);
  await writeFile(briefPath, JSON.stringify(brief));
  return { folder, briefPath };
}

async function run(argv: string[]) {
  const written = { out: '', err: '' };
  const io = {
    stdout: { write: (text: string) => { written.out += text; } },
    stderr: { write: (text: string) => { written.err += text; } },
  } as unknown as CliIo;
  const exitCode = await runUpdateCommand(argv, io);
  return { exitCode, ...written };
}

function update({ folder, briefPath }: Job, ...more: string[]) {
  return run([folder, '--brief', briefPath, ...more]);
}

function digestIn(output: string): string {
  const digest = /--apply ([0-9a-f]{64})/.exec(output)?.[1];
  assert.ok(digest !== undefined, output);
  return digest;
}

async function textsOf(folder: string) {
  return { deck: await readFile(join(folder, 'deck.json'), 'utf8'), plan: await readFile(join(folder, 'plan.json'), 'utf8') };
}

async function assertUntouched(folder: string): Promise<void> {
  assert.deepEqual(await textsOf(folder), { deck: deckText, plan: planText });
}

test('arguments: one folder and one brief, nothing blank', () => {
  assert.deepEqual(parseUpdateArguments(['job', '--brief', 'b.json']), { folder: 'job', briefPath: 'b.json', wordsPath: null, confirmedDigest: null });
  assert.deepEqual(parseUpdateArguments(['job', '--brief', 'b.json', '--words', 'w.json', '--apply', 'abc']), { folder: 'job', briefPath: 'b.json', wordsPath: 'w.json', confirmedDigest: 'abc' });
  for (const argv of [[], ['job'], ['--brief', 'b.json'], ['a', 'b', '--brief', 'b.json'], ['job', '--brief', ''], ['job', '--brief', 'b.json', '--apply', ' '], ['job', '--brief', 'b.json', '--force']]) {
    assert.equal(parseUpdateArguments(argv), null, argv.join(' '));
  }
});

test('bad usage prints the usage line and exits with 2', async () => {
  assert.deepEqual(await run(['job']), { exitCode: 2, out: '', err: `${UPDATE_USAGE_LINE}\n` });
});

test('a preview shows the old and new words and writes nothing', async () => {
  const job = await newJob(newCount);
  const { exitCode, out, err } = await update(job);
  assert.equal(exitCode, 0, err);
  assert.match(out, /Facts: 1 changed, 0 new, 0 gone, 3 the same/);
  assert.match(out, /Slides: 1 part changed/);
  assert.match(out, /Scenes: 1 of 4 reached by the change/);
  assert.match(out, /scn_02 said .*318/);
  assert.match(out, /scn_02 would say .*324/);
  assert.match(out, /3 of 4 scenes look exactly as before/);
  await assertUntouched(job.folder);
  assert.deepEqual((await readdir(job.folder)).sort(), ['deck.json', 'plan.json']);
});

test('--apply with the previewed digest writes the update and keeps the earlier files', async () => {
  const job = await newJob(newCount);
  const digest = digestIn((await update(job)).out);
  const { exitCode, out, err } = await update(job, '--apply', digest);
  assert.equal(exitCode, 0, err);
  assert.match(out, /1 of 4 scenes changed; plan revision 1/);

  const now = await textsOf(job.folder);
  assert.match(now.deck, /All 324 checkout tests pass/);
  assert.doesNotMatch(now.deck, /318/);
  assert.match(now.plan, /324/);
  assert.doesNotMatch(now.plan, /318/);
  assert.equal(await readFile(join(job.folder, 'deck.previous.json'), 'utf8'), deckText);
  assert.equal(await readFile(join(job.folder, 'plan.previous.json'), 'utf8'), planText);
  assert.deepEqual((await readdir(job.folder)).sort(), ['deck.json', 'deck.previous.json', 'plan.json', 'plan.previous.json']);

  const again = await update(job);
  assert.equal(again.exitCode, 0);
  assert.match(again.out, /nothing to update/);
});

test('a digest of another brief, or of a plan that changed since, is refused', async () => {
  const job = await newJob(newCount);
  const digest = digestIn((await update(job)).out);
  await writeFile(job.briefPath, JSON.stringify(changedBrief((brief) => setFirstPoint(brief, 'All 330 checkout tests pass'))));
  const otherBrief = await update(job, '--apply', digest);
  assert.equal(otherBrief.exitCode, 1);
  assert.match(otherBrief.err, /not the update that was previewed/);
  await assertUntouched(job.folder);

  await writeFile(job.briefPath, JSON.stringify(newCount));
  const editedPlan = planText.replace('"revision":0', '"revision":1');
  assert.notEqual(editedPlan, planText);
  await writeFile(join(job.folder, 'plan.json'), editedPlan);
  assert.equal((await update(job, '--apply', digest)).exitCode, 1);
  assert.deepEqual(await textsOf(job.folder), { deck: deckText, plan: editedPlan });
});
