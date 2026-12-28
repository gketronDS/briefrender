// What render accepts from presenter.json, and every hostile or stale one it refuses.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { voicePlan } from '../testing/voice-plan.ts';
import { loadPresenterTrack, MAX_CAMERA_FILE_BYTES } from './presenter-file.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-presenter-file-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

const sha256 = (data: string): string => createHash('sha256').update(data).digest('hex');
const plan = voicePlan([{ id: 'scn_01', text: 'Revenue climbs.' }, { id: 'scn_02', text: 'Costs fall.' }]);
// The loader compares bytes and never decodes them; the export checks what the file holds.
const CAMERA_BYTES = 'camera';
const TAKE = 'voice/takes/scn_01/take-1.mp4';
const goodEntry = { scene_id: 'scn_01', file: TAKE, sha256: sha256(CAMERA_BYTES), duration_ms: 500, width_px: 1280, height_px: 720, audio_sha256: 'a'.repeat(64) };

function presenterJson(entries: unknown[], change: object = {}): string {
  return JSON.stringify({ format: 'briefrender-presenter/1', corner: 'top_left', size: 'large', scenes: entries, ...change });
}

async function jobWith(text: string | null): Promise<string> {
  const jobFolder = await mkdtemp(join(scratch, 'job-'));
  await mkdir(join(jobFolder, 'voice/takes/scn_01'), { recursive: true });
  await writeFile(join(jobFolder, TAKE), CAMERA_BYTES);
  if (text !== null) {
    await writeFile(join(jobFolder, 'presenter.json'), text);
  }
  return jobFolder;
}

async function problemsOf(jobFolder: string): Promise<string[]> {
  const track = await loadPresenterTrack(jobFolder, plan);
  assert.ok(track.status === 'refused', JSON.stringify(track));
  for (const problem of track.problems) {
    assert.match(problem, /^[^\n]+; choose the camera take again, or delete presenter\.json to show no faces\.$/);
  }
  return track.problems;
}

async function onlyProblem(text: string): Promise<string> {
  const problems = await problemsOf(await jobWith(text));
  assert.equal(problems.length, 1, problems.join('\n'));
  return problems[0] ?? '';
}

test('no presenter.json is absent', async () => {
  assert.deepStrictEqual(await loadPresenterTrack(await jobWith(null), plan), { status: 'absent' });
});

test('a matching entry gives the scene its face', async () => {
  const track = await loadPresenterTrack(await jobWith(presenterJson([goodEntry])), plan);
  assert.ok(track.status === 'ready', JSON.stringify(track));
  assert.equal(track.choice.corner, 'top_left');
  assert.equal(track.choice.size, 'large');
  const face = { path: TAKE, sha256: goodEntry.sha256, durationMs: 500, widthPx: 1280, heightPx: 720, audioSha256: 'a'.repeat(64) };
  assert.deepStrictEqual([...track.choice.faces], [['scn_01', face]]);
});

test('a file that is no presenter file is refused, and the reason names the field', async () => {
  const cases: [text: string, reason: RegExp][] = [
    ['{', /not valid JSON/],
    ['[]', /\(top level\)/],
    [presenterJson([], { format: 'briefrender-presenter/2' }), /format/],
    [presenterJson([], { corner: 'middle' }), /corner/],
    [presenterJson([], { size: 0.9 }), /size/],
    [presenterJson({} as unknown[]), /scenes/],
    [presenterJson([goodEntry, { ...goodEntry }]), /a scene is listed twice/],
    [presenterJson(Array.from({ length: 61 }, (_, index) => ({ ...goodEntry, scene_id: `scn_${index}` }))), /scenes/],
    [' '.repeat(1_000_001), /larger than 1 MB/],
  ];
  for (const [text, reason] of cases) {
    assert.match(await onlyProblem(text), reason);
  }
  const changes: Record<string, unknown>[] = [
    { width_px: 1e9 }, { height_px: 1e9 }, { width_px: 641 }, { height_px: -2 }, { width_px: '1280' },
    { duration_ms: 1e9 }, { duration_ms: 0 }, { duration_ms: 1.5 }, { sha256: 'A'.repeat(64) }, { audio_sha256: null }, { file: ['a.mp4'] }, { scene_id: 7 },
  ];
  for (const change of changes) {
    const field = Object.keys(change)[0] ?? '';
    assert.match(await onlyProblem(presenterJson([{ ...goodEntry, ...change }])), new RegExp(`scenes\\.0\\.${field}`));
  }
});

test('a camera file that is not a file inside the job folder is refused', async () => {
  for (const file of ['../take.mp4', '/etc/passwd', 'voice/../../take.mp4', 'C:\\take.mp4', '', 'voice//take.mp4', 'a\u0000.mp4', 'http://example.com/a.mp4']) {
    assert.match(await onlyProblem(presenterJson([{ ...goodEntry, file }])), /is not a path inside the job folder, so it was not read/);
  }
  assert.match(await onlyProblem(presenterJson([{ ...goodEntry, file: 'voice/takes/scn_01/gone.mp4' }])), /is missing/);
  assert.match(await onlyProblem(presenterJson([{ ...goodEntry, file: 'voice/takes/list.m3u8' }])), /is not an \.mp4 file/);

  const outside = join(scratch, 'outside.mp4');
  await writeFile(outside, CAMERA_BYTES);
  const linked = await jobWith(presenterJson([goodEntry]));
  await rm(join(linked, TAKE));
  await symlink(outside, join(linked, TAKE));
  assert.match((await problemsOf(linked)).join(), /leads outside the job folder, so it was not read/);
});

test('a changed or huge camera file is refused by name', async () => {
  const changed = await onlyProblem(presenterJson([{ ...goodEntry, sha256: 'b'.repeat(64) }]));
  assert.equal(
    changed,
    `Scene "scn_01": its camera video "${TAKE}" is not the one presenter.json records; choose the camera take again, or delete presenter.json to show no faces.`,
  );
  const huge = await jobWith(presenterJson([goodEntry]));
  await truncate(join(huge, TAKE), MAX_CAMERA_FILE_BYTES + 1);
  assert.match((await problemsOf(huge)).join(), /is larger than 100 MB/);
});

const GONE_SCENE_PROBLEM =
  'Scene "scn_09": presenter.json has a camera video for it, but plan.json has no such scene; ' +
  'remove its entry from presenter.json, or delete presenter.json to show no faces.';

test('a face for a scene that is not in the plan is refused, with advice that can be followed', async () => {
  const track = await loadPresenterTrack(await jobWith(presenterJson([goodEntry, { ...goodEntry, scene_id: 'scn_09' }])), plan);
  assert.deepStrictEqual(track, { status: 'refused', problems: [GONE_SCENE_PROBLEM] });
});

test('on request that face is left out and the others stay, but any other problem is still refused', async () => {
  const goneEntry = { ...goodEntry, scene_id: 'scn_09', file: 'voice/takes/scn_09/gone.mp4' };
  const track = await loadPresenterTrack(await jobWith(presenterJson([goneEntry, goodEntry])), plan, { leaveOutGoneScenes: true });
  assert.ok(track.status === 'ready', JSON.stringify(track));
  assert.deepStrictEqual([...track.choice.faces.keys()], ['scn_01']);
  assert.deepStrictEqual(track.goneSceneProblems, [GONE_SCENE_PROBLEM]);
  const changed = await jobWith(presenterJson([goneEntry, { ...goodEntry, sha256: 'b'.repeat(64) }]));
  const refused = await loadPresenterTrack(changed, plan, { leaveOutGoneScenes: true });
  assert.ok(refused.status === 'refused');
  assert.equal(refused.problems.length, 1);
  assert.match(refused.problems.join(), /is not the one presenter\.json records/);
});

test('presenter.json itself may not be a link out of the folder, a link to nothing or a folder', async () => {
  const outside = join(scratch, 'outside.json');
  await writeFile(outside, presenterJson([goodEntry]));
  const linked = await jobWith(null);
  await symlink(outside, join(linked, 'presenter.json'));
  assert.match((await problemsOf(linked)).join(), /a link that leads outside the job folder/);
  const dangling = await jobWith(null);
  await symlink(join(scratch, 'nothing'), join(dangling, 'presenter.json'));
  assert.match((await problemsOf(dangling)).join(), /not a file that can be read/);
  const folder = await jobWith(null);
  await mkdir(join(folder, 'presenter.json'));
  assert.match((await problemsOf(folder)).join(), /not a file that can be read/);
});
