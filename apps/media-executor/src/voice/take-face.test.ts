// What using a take writes into presenter.json, and what is left alone.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { voicePlan } from '../testing/voice-plan.ts';
import { loadPresenterTrack } from './presenter-file.ts';
import { removeFace, setPresenterLook, showFaceOfTake } from './take-face.ts';
import type { FaceWork } from './take-face.ts';
import { addTakes } from './takes.ts';

const scratch = await realpath(await mkdtemp(join(tmpdir(), 'briefrender-take-face-')));
after(() => rm(scratch, { recursive: true, force: true }));
const plan = voicePlan([{ id: 'scn_01', text: 'Revenue climbs.' }, { id: 'scn_02', text: 'Costs fall.' }]);
const sha256 = (content: string): string => createHash('sha256').update(content).digest('hex');

// Two camera takes of the first scene, one of the second, and then one of sound only.
async function newWork(): Promise<FaceWork> {
  const realJobFolder = await mkdtemp(join(scratch, 'job-'));
  const source = async (content: string): Promise<string> => {
    const path = join(await mkdtemp(join(scratch, 'source-')), 'file');
    await writeFile(path, content);
    return path;
  };
  for (const [sceneId, name] of [['scn_01', 'one'], ['scn_01', 'two'], ['scn_02', 'other']] as const) {
    const video = { sourcePath: await source(`${name} picture`), widthPx: 640, heightPx: 480, pictureCount: 31 };
    await addTakes(realJobFolder, [{ sceneId, sourcePath: await source(`${name} sound`), extension: '.wav', durationMs: 1001, narrationSha256: 'a'.repeat(64), origin: 'recorded', video }]);
  }
  await addTakes(realJobFolder, [{ sceneId: 'scn_01', sourcePath: await source('sound only'), extension: '.wav', durationMs: 1000, narrationSha256: 'a'.repeat(64), origin: 'recorded' }]);
  return { realJobFolder, plan };
}

const textOf = (work: FaceWork): Promise<string> => readFile(join(work.realJobFolder, 'presenter.json'), 'utf8');
const fileOf = async (work: FaceWork): Promise<any> => JSON.parse(await textOf(work));
const hasFile = async (work: FaceWork): Promise<boolean> => (await readdir(work.realJobFolder)).includes('presenter.json');

test('a camera take shows its face, bound to its own sound, and the export accepts the file', async () => {
  const work = await newWork();
  assert.deepEqual(await showFaceOfTake(work, 'scn_02', 1, true), { notes: [] });
  assert.deepEqual(await showFaceOfTake(work, 'scn_01', 1, true), { notes: [] });
  assert.deepEqual(await showFaceOfTake(work, 'scn_01', 2, true), { notes: [] });
  const file = await fileOf(work);
  assert.deepEqual([file.format, file.corner, file.size, file.scenes.map((entry: any) => entry.scene_id)], ['briefrender-presenter/1', 'bottom_right', 'medium', ['scn_01', 'scn_02']]);
  assert.deepEqual(file.scenes[0], {
    scene_id: 'scn_01', file: 'voice/takes/scn_01/take-2.mp4', sha256: sha256('two picture'), duration_ms: 1033, width_px: 640, height_px: 480, audio_sha256: sha256('two sound'),
  });
  assert.equal((await loadPresenterTrack(work.realJobFolder, plan)).status, 'ready');
});

test('a take without a picture, its sound alone, and clearing take the face away; the last one takes the file', async () => {
  const removals = [
    (work: FaceWork) => showFaceOfTake(work, 'scn_01', 3, true),
    (work: FaceWork) => showFaceOfTake(work, 'scn_01', 1, false),
    (work: FaceWork) => removeFace(work, 'scn_01'),
  ];
  for (const remove of removals) {
    const work = await newWork();
    await showFaceOfTake(work, 'scn_01', 1, true);
    await showFaceOfTake(work, 'scn_02', 1, true);
    await remove(work);
    assert.deepEqual((await fileOf(work)).scenes.map((entry: any) => entry.scene_id), ['scn_02']);
    await removeFace(work, 'scn_02');
    assert.equal(await hasFile(work), false);
  }
});

test('a look that was chosen stays without any face, and the usual look needs no file', async () => {
  const work = await newWork();
  assert.equal(await setPresenterLook(work, { corner: 'bottom_right', size: 'medium' }), null);
  assert.equal(await hasFile(work), false);
  assert.equal(await setPresenterLook(work, { corner: 'top_left', size: 'large' }), null);
  await showFaceOfTake(work, 'scn_01', 1, true);
  await removeFace(work, 'scn_01');
  const { corner, size, scenes } = await fileOf(work);
  assert.deepEqual({ corner, size, scenes }, { corner: 'top_left', size: 'large', scenes: [] });
  await showFaceOfTake(work, 'scn_01', 1, true);
  await setPresenterLook(work, { corner: 'bottom_right', size: 'medium' });
  assert.equal((await fileOf(work)).scenes.length, 1);
  await removeFace(work, 'scn_01');
  assert.equal(await hasFile(work), false);
});

test('a broken presenter.json is never written over', async () => {
  const outside = join(scratch, 'outside.json');
  await writeFile(outside, '{}');
  for (const isLink of [false, true]) {
    const work = await newWork();
    const path = join(work.realJobFolder, 'presenter.json');
    await (isLink ? symlink(outside, path) : writeFile(path, '{ mine'));
    const { notes } = await showFaceOfTake(work, 'scn_01', 1, true);
    assert.match(notes.join(), /^The sound of take 1 is used, but the face is not shown: presenter\.json cannot be used/);
    assert.deepEqual(await showFaceOfTake(work, 'scn_01', 1, false), { notes: [] });
    await removeFace(work, 'scn_01');
    assert.match((await setPresenterLook(work, { corner: 'top_left', size: 'small' }))?.problem ?? '', /^presenter\.json cannot be used.*Nothing was changed\.$/);
    assert.equal(await textOf(work), isLink ? '{}' : '{ mine');
  }
});

test('a picture that is gone or changed is not shown, and the earlier face goes too', async () => {
  const work = await newWork();
  const picture = join(work.realJobFolder, 'voice/takes/scn_01/take-1.mp4');
  await showFaceOfTake(work, 'scn_01', 2, true);
  await writeFile(picture, 'changed');
  assert.match((await showFaceOfTake(work, 'scn_01', 1, true)).notes.join(), /take-1\.mp4" is no longer the one that was saved/);
  assert.equal(await hasFile(work), false);
  await rm(picture);
  assert.match((await showFaceOfTake(work, 'scn_01', 1, true)).notes.join(), /take-1\.mp4" is missing/);
});

test('scenes that the plan has lost are left out when the file is written again', async () => {
  const work = await newWork();
  await showFaceOfTake(work, 'scn_01', 1, true);
  await showFaceOfTake(work, 'scn_02', 1, true);
  const shorter = voicePlan([{ id: 'scn_02', text: 'Costs fall.' }]);
  await setPresenterLook({ ...work, plan: shorter }, { corner: 'top_left', size: 'small' });
  assert.deepEqual((await fileOf(work)).scenes.map((entry: any) => entry.scene_id), ['scn_02']);
});
