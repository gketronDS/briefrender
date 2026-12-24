import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { readInputDeck, readReferenceRun } from '../../orchestrator/director/testing/reference-runs.ts';
import { runEditCommand } from './edit-command.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-edit-notes-test-'));
after(() => rm(scratch, { recursive: true, force: true }));
const deck = await readInputDeck('basic-shapes');
const startPlan = parseVideoPlan((await readReferenceRun('basic-shapes', 'standard')).video_plan);

let folderCount = 0;
interface Job {
  plan?: VideoPlan;
  files?: Record<string, string>;
  flags?: string[];
}

// Runs an accepted edit and returns the lines printed after "Wrote ...". Every other file of
// the folder must be left as it was.
async function notesAfter(ops: [path: string, value: unknown][], { plan = startPlan, files = {}, flags = [] }: Job = {}): Promise<string[]> {
  folderCount += 1;
  const folder = join(scratch, `job-${folderCount}`);
  await mkdir(folder);
  const edits = { base_revision: plan.revision, ops: ops.map(([path, value]) => ({ op: 'replace', path, value })) };
  const allFiles: Record<string, string> = { 'deck.json': JSON.stringify(deck), 'ops.json': JSON.stringify(edits), ...files };
  for (const [name, content] of Object.entries({ ...allFiles, 'plan.json': JSON.stringify(plan) })) {
    await writeFile(join(folder, name), content);
  }
  let printed = '';
  const stream = { write: (text: string) => (printed += text) };
  assert.equal(await runEditCommand([folder, '--ops', join(folder, 'ops.json'), ...flags], { stdout: stream, stderr: stream }), 0, printed);
  assert.deepEqual((await readdir(folder)).sort(), [...Object.keys(allFiles), 'plan.json'].sort());
  for (const [name, content] of Object.entries(allFiles)) {
    assert.equal(await readFile(join(folder, name), 'utf8'), content, name);
  }
  const lines = printed.trimEnd().split('\n');
  return lines.slice(lines.findIndex((line) => line.startsWith('Wrote ')) + 1);
}

const NEW_TEXT: [string, unknown] = ['/scenes/scn_02/narration/text', 'Short.'];
const REASSEMBLE = { flags: ['--reassemble'] };

test('an edit that leaves nothing behind prints no note', async () => {
  assert.deepEqual(await notesAfter([['/outline', 'New.']]), []);
  assert.deepEqual(await notesAfter([NEW_TEXT], REASSEMBLE), []);
});

test('a cleared fact check is said', async () => {
  const plan = { ...startPlan, fact_check: { passed: true, unsupported_claims: [], questions: [] } };
  const note = 'The fact check was cleared, because it describes the earlier plan; run check again.';
  assert.deepEqual(await notesAfter([NEW_TEXT], { plan, ...REASSEMBLE }), [note]);
  assert.deepEqual(await notesAfter([['/outline', 'New.']], { plan }), []);
});

test('timing that still fits the earlier words or elements is said', async () => {
  const advice = 'because --reassemble was not used; set them in another edit.';
  assert.deepEqual(await notesAfter([NEW_TEXT]), [`Scene "scn_02": duration and camera moves still fit the earlier plan, ${advice}`]);
  assert.deepEqual(await notesAfter([NEW_TEXT, ['/scenes/scn_02/duration', 2]]), [`Scene "scn_02": camera moves still fit the earlier plan, ${advice}`]);
  const elements: [string, unknown][] = [['/scenes/scn_02/element_ids', ['el_2_3', 'el_2_1']]];
  assert.deepEqual(await notesAfter(elements), [`Scene "scn_02": camera moves still fit the earlier plan, ${advice}`]);
  assert.deepEqual(await notesAfter([NEW_TEXT, ['/scenes/scn_02/duration', 2], ['/scenes/scn_02/focus_order', []]]), []);
});

test('each scene --reassemble skips is said, with the reason', async () => {
  const notes = await notesAfter([NEW_TEXT, ['/scenes/scn_02/duration', 2]], REASSEMBLE);
  assert.deepEqual(notes, ['Scene "scn_02" was not reassembled, because an op sets its duration; its camera moves are as they were.']);
  const both = await notesAfter([NEW_TEXT, ['/scenes/scn_02/duration', 2], ['/scenes/scn_02/focus_order', []]], REASSEMBLE);
  assert.deepEqual(both, ['Scene "scn_02" was not reassembled, because ops set its duration and camera moves.']);
});
