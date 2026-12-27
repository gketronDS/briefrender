import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { planFingerprint } from '../../orchestrator/director/plan-fingerprint.ts';
import { readInputDeck, readReferenceRun } from '../../orchestrator/director/testing/reference-runs.ts';
import type { CliIo } from './cli.ts';
import { EDIT_USAGE_LINE, parseEditArguments, runEditCommand } from './edit-command.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-edit-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

const deckText = JSON.stringify(await readInputDeck('basic-shapes'));
const startPlan = parseVideoPlan((await readReferenceRun('basic-shapes', 'standard')).video_plan);
const startPlanText = JSON.stringify(startPlan);
// Ties an ops file to startPlan.
const BASE = { base_revision: 0, base_fingerprint: planFingerprint(startPlan) };

let folderCount = 0;
// A job folder with deck.json, plan.json and ops.json. `ops` is written as given when it is text.
async function jobFolder(ops: unknown, files: { deck?: string; plan?: string } = {}): Promise<string> {
  folderCount += 1;
  const folder = join(scratch, `job-${folderCount}`);
  await mkdir(folder);
  await writeFile(join(folder, 'deck.json'), files.deck ?? deckText);
  await writeFile(join(folder, 'plan.json'), files.plan ?? startPlanText);
  await writeFile(join(folder, 'ops.json'), typeof ops === 'string' ? ops : JSON.stringify(ops));
  return folder;
}

async function edit(argv: string[], options: Parameters<typeof runEditCommand>[2] = {}) {
  let stdout = '';
  let stderr = '';
  const io: CliIo = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const exitCode = await runEditCommand(argv, io, options);
  return { exitCode, stdout, stderr };
}

async function editFolder(folder: string, ...flags: string[]) {
  return edit([folder, '--ops', join(folder, 'ops.json'), ...flags]);
}

function replace(path: string, value: unknown) {
  return { op: 'replace', path, value };
}

async function readPlan(folder: string): Promise<VideoPlan> {
  return parseVideoPlan(JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8')));
}

// Refused with exactly this sentence, and the folder is as it was.
async function assertRefused(folder: string, expected: string | RegExp, planText = startPlanText): Promise<void> {
  const run = await editFolder(folder);
  assert.equal(run.exitCode, 1);
  assert.equal(run.stdout, '');
  if (typeof expected === 'string') {
    assert.equal(run.stderr, expected);
  } else {
    assert.match(run.stderr, expected);
  }
  assert.doesNotMatch(run.stderr, /\n {4}at /, 'no stack trace');
  assert.equal(await readFile(join(folder, 'plan.json'), 'utf8'), planText);
  assert.deepEqual((await readdir(folder)).sort(), ['deck.json', 'ops.json', 'plan.json']);
}

const NEW_TEXT = replace('/scenes/scn_02/narration/text', 'Sales in EMEA were forty-two.');

test('arguments: one folder and an ops file', () => {
  assert.deepEqual(parseEditArguments(['job', '--ops', 'a.json']), { folder: 'job', opsPath: 'a.json', reassemble: false });
  assert.deepEqual(parseEditArguments(['--reassemble', '--ops', 'a.json', 'job']), { folder: 'job', opsPath: 'a.json', reassemble: true });
  for (const argv of [[], ['job'], ['--ops', 'a.json'], ['job', 'b', '--ops', 'a.json'], [' ', '--ops', 'a.json'], ['job', '--ops', ''], ['job', '--ops', 'a.json', '--x']]) {
    assert.equal(parseEditArguments(argv), null, argv.join(' '));
  }
});

test('bad usage prints the usage line and exits with 2', async () => {
  assert.deepEqual(await edit([]), { exitCode: 2, stdout: '', stderr: `${EDIT_USAGE_LINE}\n` });
});

test('an edit writes the new plan and prints one line per edited scene', async () => {
  const folder = await jobFolder({ ...BASE, ops: [NEW_TEXT, replace('/outline', 'Sales.'), replace('/scenes/scn_01/duration', 5)] });
  const run = await editFolder(folder);
  assert.equal(run.exitCode, 0, run.stderr);
  const plan = await readPlan(folder);
  assert.deepEqual(run.stdout.split('\n'), [
    'Edited scn_01: duration',
    'Edited scn_02: narration/text',
    'Edited outline',
    `Plan ${startPlan.id}: revision 1, 25.8 s`,
    `For the next edit: "base_revision": 1, "base_fingerprint": "${planFingerprint(plan)}"`,
    `Wrote ${join(folder, 'plan.json')}`,
    'Scene "scn_02": duration and camera moves still fit the earlier plan, because --reassemble was not used; set them in another edit.',
    'Scene "scn_01": camera moves still fit the earlier duration; set them in another edit.',
    '',
  ]);
  assert.equal(plan.revision, 1);
  assert.equal(plan.outline, 'Sales.');
  assert.equal(plan.scenes[1]?.narration.text, NEW_TEXT.value);
  assert.deepEqual((await readdir(folder)).sort(), ['deck.json', 'ops.json', 'plan.json']);
});

test('--reassemble times the changed scene again and says so', async () => {
  const folder = await jobFolder({ ...BASE, ops: [NEW_TEXT] });
  const run = await editFolder(folder, '--reassemble');
  assert.equal(run.exitCode, 0, run.stderr);
  assert.match(run.stdout, /^Edited scn_02: narration\/text; reassembled: duration 13\.85 s to 2\.00 s, 4 camera moves\n/);
  assert.equal((await readPlan(folder)).scenes[1]?.duration, 2);
});

test('the same ops file cannot be applied twice', async () => {
  const folder = await jobFolder({ ...BASE, ops: [NEW_TEXT] });
  assert.equal((await editFolder(folder)).exitCode, 0);
  const planText = await readFile(join(folder, 'plan.json'), 'utf8');
  const sentence = 'The ops were made for revision 0, but plan.json is at revision 1; read the plan again and redo the edit.';
  await assertRefused(folder, `Cannot edit: 1 problem(s) found. Nothing was changed.\n  ${sentence}\n`, planText);
});

test('ops written for an earlier plan are refused by the next plan, also at revision 0', async () => {
  const newPlanText = JSON.stringify({ ...startPlan, outline: 'Another plan of the same deck.' });
  const folder = await jobFolder({ ...BASE, ops: [NEW_TEXT] }, { plan: newPlanText });
  const sentence = 'The ops were made for a plan with other content, although its revision was also 0; read the plan again and redo the edit.';
  await assertRefused(folder, `Cannot edit: 1 problem(s) found. Nothing was changed.\n  ${sentence}\n`, newPlanText);
});

test('one bad op refuses the whole edit', async () => {
  const folder = await jobFolder({ ...BASE, ops: [NEW_TEXT, replace('/scenes/scn_9/duration', 4)] });
  await assertRefused(folder, 'Cannot edit: 1 problem(s) found. Nothing was changed.\n  Op 2: the plan has no scene "scn_9".\n');
});

test('at most 20 problems are listed', async () => {
  const folder = await jobFolder({ ...BASE, ops: Array(30).fill(replace('/id', 'x')) });
  await assertRefused(folder, /^Cannot edit: 30 problem\(s\) found[^]*\n {2}Op 20: [^\n]*\n {2}and 10 more\n$/);
});

test('a plan made for another deck is refused', async () => {
  const planText = JSON.stringify({ ...startPlan, deck_id: 'deck_\u001b[2J' });
  const folder = await jobFolder({ ...BASE, ops: [NEW_TEXT] }, { plan: planText });
  await assertRefused(folder, /plan\.json was made from deck "deck_\\u001b\[2J", but deck\.json is deck "deck_7a11d20a815b8274"/, planText);
});

test('an ops file that cannot be used is refused in one sentence', async () => {
  const ops = { ...BASE, ops: [NEW_TEXT] };
  await assertRefused(await jobFolder('{"base_revision": 0,'), /^Cannot read ops: .*ops\.json is not a list of edits \(not valid JSON\)\n$/);
  await assertRefused(await jobFolder('{"base_revision": 0, "ops": [NaN]}'), /not valid JSON/);
  await assertRefused(await jobFolder(JSON.stringify(ops).padEnd(1_000_001)), /^Cannot read ops: .*ops\.json is larger than 1 MB\n$/);
  await assertRefused(await jobFolder([]), /The ops must be an object with "base_revision"/);
  const atTheLimit = await jobFolder(JSON.stringify(ops).padEnd(1_000_000));
  assert.equal((await editFolder(atTheLimit)).exitCode, 0);
});

test('an ops file that is missing or a folder is refused', async () => {
  const folder = await jobFolder('');
  const missing = join(folder, 'none.json');
  assert.deepEqual(await edit([folder, '--ops', missing]), { exitCode: 1, stdout: '', stderr: `Cannot read ops: ${missing} (ENOENT)\n` });
  assert.equal((await edit([folder, '--ops', folder])).stderr, `Cannot read ops: ${folder} (EISDIR)\n`);
});

test('a deck or plan that cannot be used is refused, with keys from the file escaped', async () => {
  const ops = { ...BASE, ops: [NEW_TEXT] };
  const hostileDeck = JSON.stringify({ id: 'd', source: {}, units: [], elements: { '\u001b[2J': {} } });
  await assertRefused(await jobFolder(ops, { deck: hostileDeck }), /^Cannot read deck: .* is not a deck \(elements\.\\u001b\[2J\.id: [^\n]*\)\n$/);
  await assertRefused(await jobFolder(ops, { plan: '[]' }), /^Cannot read plan: .* is not a video plan \([^\n]*\)\n$/, '[]');
  const empty = join(scratch, 'empty');
  await mkdir(empty);
  assert.equal((await edit([empty, '--ops', 'x'])).stderr, `Cannot read deck: ${join(empty, 'deck.json')} (ENOENT)\n`);
});

test('a value nested too deeply to write is refused', async () => {
  const deep = `${'['.repeat(200_000)}${']'.repeat(200_000)}`;
  const folder = await jobFolder(`{"base_revision":0,"base_fingerprint":"${BASE.base_fingerprint}","ops":[{"op":"replace","path":"/scenes/scn_02/focus_order","value":[{"kind":"hold","start":0,"duration":1,"extra":${deep}}]}]}`);
  await assertRefused(folder, 'Cannot edit: the plan or an op holds lists nested too deeply to write. Nothing was changed.\n');
});

test('a plan.json that changes during the edit is not overwritten', async () => {
  const folder = await jobFolder({ ...BASE, ops: [NEW_TEXT] });
  const planPath = join(folder, 'plan.json');
  const argv = [folder, '--ops', join(folder, 'ops.json')];
  const run = await edit(argv, { beforeReplace: () => writeFile(planPath, 'changed') });
  assert.equal(run.exitCode, 1);
  assert.equal(run.stdout, '');
  assert.match(run.stderr, /^.*plan\.json was changed by another program during this edit, so it was not replaced;[^\n]*\n$/);
  assert.equal(await readFile(planPath, 'utf8'), 'changed');

  // Removed counts as changed: it is not brought back.
  await writeFile(planPath, startPlanText);
  assert.equal((await edit(argv, { beforeReplace: () => rm(planPath) })).exitCode, 1);
  assert.deepEqual((await readdir(folder)).sort(), ['deck.json', 'ops.json']);
});
