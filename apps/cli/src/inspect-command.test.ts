import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { planFingerprint } from '../../orchestrator/director/plan-fingerprint.ts';
import { readInputDeck, readReferenceRun } from '../../orchestrator/director/testing/reference-runs.ts';
import type { CliIo } from './cli.ts';
import { INSPECT_USAGE_LINE, runInspectCommand } from './inspect-command.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-inspect-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

const deck = await readInputDeck('basic-shapes');
const plan = parseVideoPlan((await readReferenceRun('basic-shapes', 'standard')).video_plan);

let folderCount = 0;
async function jobFolder(someDeck: Deck, somePlan: unknown = null): Promise<string> {
  folderCount += 1;
  const folder = join(scratch, `job-${folderCount}`);
  await mkdir(folder);
  await writeFile(join(folder, 'deck.json'), JSON.stringify(someDeck));
  if (somePlan !== null) {
    await writeFile(join(folder, 'plan.json'), JSON.stringify(somePlan));
  }
  return folder;
}

async function inspect(argv: string[]) {
  let stdout = '';
  let stderr = '';
  const io: CliIo = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const exitCode = await runInspectCommand(argv, io);
  return { exitCode, stdout, stderr };
}

// The basic-shapes deck with a slide picture on its second slide.
const background = { sha256: 'a'.repeat(64), media_type: 'image/png', path: 'assets/slide-two.png', url: null };
const picturedDeck: Deck = { ...deck, units: deck.units.map((unit) => (unit.id === 'unit_2' ? { ...unit, background } : unit)) };

test('bad usage prints the usage line and exits with 2', async () => {
  for (const argv of [[], [''], ['a', 'b'], ['a', '--ops', 'x']]) {
    assert.deepEqual(await inspect(argv), { exitCode: 2, stdout: '', stderr: `${INSPECT_USAGE_LINE}\n` });
  }
});

test('a deck with no plan lists its slides, elements and evidence', async () => {
  const folder = await jobFolder(picturedDeck);
  const run = await inspect([folder]);
  assert.equal(run.exitCode, 0, run.stderr);
  const lines = run.stdout.split('\n');
  assert.equal(lines[0], 'Deck deck_7a11d20a815b8274: 3 slides');
  const secondSlide = lines.slice(lines.indexOf('unit_2: picture slide-two.png, title "Quarterly results"'));
  assert.deepEqual(secondSlide.slice(0, 6), [
    'unit_2: picture slide-two.png, title "Quarterly results"',
    '  el_2_1: text, box x=0.1 y=0.133 w=0.4 h=0.133, "Quarterly results"',
    '    evidence el_2_1:text:0 "Quarterly results"',
    '  el_2_2: image, box x=0.5 y=0.133 w=0.2 h=0.267',
    '  el_2_3: table, box x=0.1 y=0.467 w=0.8 h=0.267',
    '    evidence el_2_3:table_cell:0.0 "Region"',
  ]);
  assert.ok(lines.includes('No plan.json yet.'));
  assert.deepEqual(await readdir(folder), ['deck.json'], 'inspect writes nothing');
});

test('a slide of a brief is said to be drawn, not to lack a picture', async () => {
  const colors = { background: '#ffffff', text: '#000000', accent: '#0000ff', muted: '#666666' };
  const briefDeck: Deck = { ...picturedDeck, brand: { name: 'Plain', colors, font_family: 'Inter', logo: null } };
  const folder = await jobFolder(briefDeck);
  const lines = (await inspect([folder])).stdout.split('\n');
  assert.ok(lines.some((line) => line.startsWith('unit_1: drawn when the video is made, title ')), lines.join('\n'));
  assert.ok(lines.includes('unit_2: picture slide-two.png, title "Quarterly results"'));
  const report = JSON.parse((await inspect([folder, '--json'])).stdout);
  assert.deepEqual(report.units.map((unit: { is_drawn: boolean }) => unit.is_drawn), [true, false, true]);
});

test('a plan adds what an edit must name, and one block per scene', async () => {
  const fourthPlan = { ...plan, revision: 4 };
  const run = await inspect([await jobFolder(deck, fourthPlan)]);
  const lines = run.stdout.split('\n');
  const planStart = lines.indexOf(`Plan ${plan.id}: revision 4, 3 scenes, 27.7 s`);
  assert.ok(planStart > 0);
  assert.equal(lines[planStart + 1], `For the next edit: "base_revision": 4, "base_fingerprint": "${planFingerprint(fourthPlan)}"`);
  const sceneStart = lines.indexOf('scn_02: shows unit_2, 13.85 s, features el_2_3');
  assert.ok(sceneStart > 0);
  assert.equal(lines[sceneStart + 1], `  narration "${plan.scenes[1]?.narration.text}"`);
  assert.equal(lines[sceneStart + 2], '  cites el_2_3:table_cell:0.0, el_2_3:table_cell:0.1');
});

test('--json holds the same as JSON', async () => {
  const run = await inspect([await jobFolder(picturedDeck, plan), '--json']);
  assert.equal(run.exitCode, 0, run.stderr);
  const report = JSON.parse(run.stdout);
  assert.deepEqual(Object.keys(report), ['deck_id', 'units', 'plan']);
  assert.deepEqual(report.units[1].elements[0], {
    id: 'el_2_1',
    kind: 'text',
    text: 'Quarterly results',
    box: { x: 0.1, y: 0.13333333333333333, w: 0.4, h: 0.13333333333333333 },
    evidence_count: 1,
    evidence: [{ id: 'el_2_1:text:0', text: 'Quarterly results' }],
  });
  assert.equal(report.units[1].picture, 'slide-two.png');
  assert.equal(report.units[0].picture, null);
  assert.equal(report.plan.revision, 0);
  assert.equal(report.plan.fingerprint, planFingerprint(plan));
  assert.equal(report.plan.made_from_this_deck, true);
  assert.deepEqual(report.plan.scenes[1], {
    id: 'scn_02',
    unit_id: 'unit_2',
    narration: plan.scenes[1]?.narration.text,
    evidence_refs: ['el_2_3:table_cell:0.0', 'el_2_3:table_cell:0.1'],
    element_ids: ['el_2_3'],
    duration: 13.846153846153845,
  });
  assert.equal(JSON.parse((await inspect([await jobFolder(deck), '--json'])).stdout).plan, null);
});

test('a plan made for another deck is pointed out', async () => {
  const folder = await jobFolder(deck, { ...plan, deck_id: 'deck_other' });
  assert.match((await inspect([folder])).stdout, /\nThis plan was made from another deck \(deck_other\); run the plan step again\.\n/);
  assert.equal(JSON.parse((await inspect([folder, '--json'])).stdout).plan.made_from_this_deck, false);
});

test('text from the files is escaped and cut, so the output stays small and safe', async () => {
  const table = deck.elements.el_2_3;
  const text = deck.elements.el_2_1;
  assert.ok(table && text);
  const hostile = `\u001b[2J\u009b1m\u202e${'word \n'.repeat(100_000)}`;
  const elements = {
    ...deck.elements,
    el_2_1: { ...text, kind: hostile, text: hostile },
    el_2_3: { ...table, table: Array.from({ length: 5_000 }, () => [hostile.slice(0, 200)]) },
  };
  const units = deck.units.map((unit) => ({ ...unit, text_context: hostile, element_ids: [...unit.element_ids, 'constructor'] }));
  const scenes = plan.scenes.map((scene) => ({ ...scene, narration: { ...scene.narration, text: hostile } }));
  const folder = await jobFolder({ ...deck, elements, units }, { ...plan, scenes });
  for (const argv of [[folder], [folder, '--json']]) {
    const run = await inspect(argv);
    assert.equal(run.exitCode, 0, run.stderr);
    assert.doesNotMatch(run.stdout, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202e]/);
  }
  const listed = (await inspect([folder])).stdout;
  assert.ok(listed.length < 60_000, `${listed.length}`);
  assert.match(listed, /\n {4}and 4980 more evidence spans\n/);
  assert.match(listed, /\n {2}constructor: not in deck\.json\n/);
});

test('--json gives every id in full, and the text form counts what it leaves out', async () => {
  const table = deck.elements.el_2_3;
  assert.ok(table);
  const longId = `el_${'x'.repeat(200)}`;
  const elements = { ...deck.elements, [longId]: { ...table, id: longId, table: Array.from({ length: 30 }, () => ['cell']) } };
  const units = deck.units.map((unit) => ({ ...unit, element_ids: [...unit.element_ids, longId] }));
  const ids = Array.from({ length: 130 }, (_, index) => `${longId}_${index}`);
  const narration = 'word '.repeat(1_000);
  const scenes = plan.scenes.map((scene) => ({ ...scene, element_ids: ids, narration: { ...scene.narration, text: narration, evidence_refs: ids } }));
  const folder = await jobFolder({ ...deck, elements, units }, { ...plan, scenes });

  const report = JSON.parse((await inspect([folder, '--json'])).stdout);
  const element = report.units[0].elements.at(-1);
  assert.equal(element.id, longId);
  assert.deepEqual([element.evidence_count, element.evidence.length], [30, 30]);
  assert.equal(element.evidence[29].id, `${longId}:table_cell:29.0`);
  assert.deepEqual(report.plan.scenes[0].element_ids, ids);
  assert.deepEqual(report.plan.scenes[0].evidence_refs, ids);
  assert.equal(report.plan.scenes[0].narration, narration);

  const text = (await inspect([folder])).stdout;
  assert.match(text, /\n {4}and 10 more evidence spans\n/);
  assert.match(text, /, features [^\n]* and 30 more\n/);
  assert.match(text, /\n {2}cites [^\n]* and 30 more\n/);
  assert.match(text, /\n {2}narration "[^\n]*…" and 1000 more characters\n/);
});

// 3,000 slides with every element of the fixture deck: several megabytes of JSON.
async function bigJobFolder(): Promise<string> {
  const allIds = Object.keys(deck.elements);
  const units = Array.from({ length: 3_000 }, (_, index) => ({ ...(deck.units[0] as Deck['units'][number]), id: `unit_${index}`, element_ids: allIds }));
  return jobFolder({ ...deck, units }, plan);
}

test('the text form is bounded in all, says what it left out, and still shows the plan', async () => {
  const folder = await bigJobFolder();
  const text = (await inspect([folder])).stdout;
  assert.ok(text.length < 250_000, `${text.length}`);
  assert.match(text, /\nand \d+ more lines about the slides; use --json for everything\n/);
  assert.match(text, /\nPlan plan_parity: revision 0, 3 scenes/);
  const report = JSON.parse((await inspect([folder, '--json'])).stdout);
  assert.equal(report.units.length, 3_000);
});

test('a reader that stops early, as head does, ends the command quietly', { timeout: 60_000 }, async () => {
  const folder = await bigJobFolder();
  const script = join(scratch, 'inspect.mjs');
  const commandUrl = new URL('./inspect-command.ts', import.meta.url).href;
  await writeFile(script, `import { runInspectCommand } from ${JSON.stringify(commandUrl)};\nprocess.exitCode = await runInspectCommand(process.argv.slice(2), process);\n`);
  for (const flags of [[], ['--json']]) {
    const child = spawn(process.execPath, [script, folder, ...flags], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.stdout.once('data', () => child.stdout.destroy());
    const [exitCode] = await once(child, 'close');
    assert.equal(stderr, '');
    assert.equal(exitCode, 0);
  }
});

test('a missing or broken deck or plan is one sentence', async () => {
  const empty = join(scratch, 'empty');
  await mkdir(empty);
  assert.deepEqual(await inspect([empty]), { exitCode: 1, stdout: '', stderr: `Cannot read deck: ${join(empty, 'deck.json')} (ENOENT)\n` });
  const run = await inspect([await jobFolder(deck, [])]);
  assert.equal(run.exitCode, 1);
  assert.equal(run.stdout, '');
  assert.match(run.stderr, /^Cannot read plan: [^\n]* is not a video plan \([^\n]*\)\n$/);
});
