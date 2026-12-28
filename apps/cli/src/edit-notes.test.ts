import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { planFingerprint } from '../../orchestrator/director/plan-fingerprint.ts';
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
  const edits = { base_revision: plan.revision, base_fingerprint: planFingerprint(plan), ops: ops.map(([path, value]) => ({ op: 'replace', path, value })) };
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

test('each file rendered from another revision is named', async () => {
  const names = ['video.mp4', 'manifest.json', 'captions.vtt', 'captions.srt', 'render-report.json'];
  const files = { 'video.mp4': 'v', 'manifest.json': '{"plan_revision":0}', 'captions.vtt': 'c', 'captions.srt': 'c', 'render-report.json': '{}' };
  const expected = names.map((name) => `${name} was made from revision 0 of the plan; run render again.`);
  assert.deepEqual(await notesAfter([['/outline', 'New.']], { files }), expected);

  // Without a video only the files that exist are named.
  assert.deepEqual(await notesAfter([['/outline', 'New.']], { files: { 'manifest.json': '{"plan_revision":0}' } }), expected.slice(1, 2));
  // A manifest that cannot be read tells nothing about the other files.
  assert.deepEqual(await notesAfter([['/outline', 'New.']], { files: { 'manifest.json': '[', 'video.mp4': 'v' } }), []);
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

test('recorded voice made for the earlier words is said', async () => {
  const audio = { sha256: 'a'.repeat(64), media_type: 'audio/wav', path: null, url: null };
  const scenes = startPlan.scenes.map((scene) => ({ ...scene, narration: { ...scene.narration, audio } }));
  const plan = { ...startPlan, scenes };
  const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
  const oldEntries = startPlan.scenes.map((scene) => ({ scene_id: scene.id, narration_sha256: sha256(scene.narration.text) }));
  const oldVoice = { 'voice.json': JSON.stringify({ scenes: oldEntries }) };
  assert.deepEqual(await notesAfter([NEW_TEXT], { plan, files: oldVoice, ...REASSEMBLE }), [
    'Scene "scn_02": narration.audio in plan.json speaks the earlier words; record it again.',
    'Scene "scn_02": the audio in voice.json speaks the earlier words; run voice again.',
  ]);
  assert.deepEqual(await notesAfter([['/outline', 'New.']], { plan, files: oldVoice }), []);

  const newVoice = { 'voice.json': JSON.stringify({ scenes: [{ scene_id: 'scn_02', narration_sha256: sha256('Short.') }] }) };
  assert.deepEqual(await notesAfter([NEW_TEXT], { files: newVoice, ...REASSEMBLE }), []);
  assert.deepEqual(await notesAfter([NEW_TEXT], { files: { 'voice.json': '{"scenes":7}' }, ...REASSEMBLE }), []);
});

const OLD_MOVES = 'Scene "scn_02": camera moves still fit the earlier duration; set them in another edit.';

test('camera moves left behind by an edit of only the duration are said', async () => {
  assert.deepEqual(await notesAfter([['/scenes/scn_02/duration', 9]]), [OLD_MOVES]);
  assert.deepEqual(await notesAfter([['/scenes/scn_02/duration', 9]], REASSEMBLE), [OLD_MOVES]);
  const sameDuration = startPlan.scenes[1]?.duration;
  assert.deepEqual(await notesAfter([['/scenes/scn_02/duration', sameDuration]]), []);
  assert.deepEqual(await notesAfter([['/scenes/scn_02/duration', 9], ['/scenes/scn_02/focus_order', []]]), []);
});

// voice.json as each driver writes it, for the words `narration` or the plan's own.
function voiceFile(driver: string, voice: string | null, narration?: string) {
  const scenes = startPlan.scenes.map((scene) => {
    const spoken = narration ?? scene.narration.text;
    return { scene_id: scene.id, narration_sha256: createHash('sha256').update(spoken).digest('hex'), driver, voice };
  });
  return { 'voice.json': JSON.stringify({ scenes }) };
}

test('a new duration that the recorded voice overrules is said, with what to do about it', async () => {
  const start = 'Scene "scn_02": the new duration was stored, but the video will not show it, because the audio in voice.json sets the length of the scene; render with --no-voice, or';
  const newRecording = `${start} make a recording of that length and run voice again.`;
  const newSilence = `${start} delete voice.json and run voice again.`;
  const duration: [string, unknown] = ['/scenes/scn_02/duration', 9];
  assert.deepEqual(await notesAfter([duration], { files: voiceFile('say', null) }), [OLD_MOVES, newRecording]);
  assert.deepEqual(await notesAfter([duration], { files: voiceFile('files', null) }), [OLD_MOVES, newRecording]);
  assert.deepEqual(await notesAfter([duration], { files: voiceFile('silence', null) }), [OLD_MOVES, newSilence]);
  assert.deepEqual(await notesAfter([['/scenes/scn_02/focus_order', []]], { files: voiceFile('say', null) }), []);

  // With new words the audio is made again anyway, and silence then takes the new duration.
  const oldWords = 'Scene "scn_02": the audio in voice.json speaks the earlier words; run voice again.';
  const both: [string, unknown][] = [NEW_TEXT, duration, ['/scenes/scn_02/focus_order', []]];
  assert.deepEqual(await notesAfter(both, { files: voiceFile('silence', null) }), [oldWords]);
  assert.deepEqual(await notesAfter(both, { files: voiceFile('say', null) }), [oldWords, newRecording]);
});

test("for a person's own recording the note does not send them to a made voice", async () => {
  const note = 'Scene "scn_02": your recording speaks the earlier words; record it again (for a file that you put in voice/ yourself, then run voice --driver files), or use its take again in the script editor if it still fits.';
  assert.deepEqual(await notesAfter([NEW_TEXT], { files: voiceFile('files', null), ...REASSEMBLE }), [note]);
});

test('audio made for another voice_id is said', async () => {
  const note = 'The audio in voice.json was not made with the new voice_id; run voice again.';
  const newVoice: [string, unknown][] = [['/voice_id', 'Samantha']];
  assert.deepEqual(await notesAfter(newVoice, { files: voiceFile('say', 'Alex') }), [note]);
  assert.deepEqual(await notesAfter(newVoice, { files: voiceFile('say', 'Samantha') }), []);
  // Recordings and silence do not depend on voice_id.
  assert.deepEqual(await notesAfter(newVoice, { files: voiceFile('files', null) }), []);
  assert.deepEqual(await notesAfter([['/outline', 'New.']], { files: voiceFile('say', 'Alex') }), []);
});
