// takes.json and the folder of takes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { addTakes, MAX_TAKES, readTakes } from './takes.ts';
import type { NewTake, Take } from './takes.ts';

const sha256 = (content: string): string => createHash('sha256').update(content).digest('hex');
const scratch = await realpath(await mkdtemp(join(tmpdir(), 'briefrender-takes-')));
after(() => rm(scratch, { recursive: true, force: true }));
const newJob = (): Promise<string> => mkdtemp(join(scratch, 'job-'));

async function newTake(content: string, change: Partial<NewTake> = {}): Promise<NewTake> {
  const sourcePath = join(await mkdtemp(join(scratch, 'source-')), 'recording');
  await writeFile(sourcePath, content);
  return { sceneId: 'scn_01', sourcePath, extension: '.wav', durationMs: 1000, narrationSha256: 'a'.repeat(64), origin: 'recorded', ...change };
}

async function takesOf(folder: string): Promise<Take[]> {
  const read = await readTakes(folder);
  assert.ok('takes' in read, JSON.stringify(read));
  return read.takes;
}

test('each take gets a file and a line of its own, and a number never used before', async () => {
  const folder = await newJob();
  assert.deepEqual(await takesOf(folder), []);
  await addTakes(folder, [await newTake('one')]);
  await addTakes(folder, [await newTake('two', { extension: '.m4a', origin: 'added' }), await newTake('other', { sceneId: 'scn_02' })]);
  const takes = await takesOf(folder);
  assert.deepEqual(takes.map((take) => [take.file, take.number, take.origin]), [
    ['voice/takes/scn_01/take-1.wav', 1, 'recorded'],
    ['voice/takes/scn_01/take-2.m4a', 2, 'added'],
    ['voice/takes/scn_02/take-1.wav', 1, 'recorded'],
  ]);
  assert.equal(await readFile(join(folder, 'voice/takes/scn_01/take-2.m4a'), 'utf8'), 'two');

  // A file that a crash left unlisted keeps its number, and so does a listed take whose file is gone.
  await writeFile(join(folder, 'voice/takes/scn_01/take-7.mp3'), 'unlisted');
  await addTakes(folder, [await newTake('eight')]);
  await rm(join(folder, 'voice/takes/scn_01/take-8.wav'));
  await addTakes(folder, [await newTake('nine')]);
  assert.equal((await takesOf(folder)).at(-1)?.number, 9);
  assert.equal(await readFile(join(folder, 'voice/takes/scn_01/take-7.mp3'), 'utf8'), 'unlisted');
});

test('a take with a picture gets both files under one number, and both hashes are of the copies', async () => {
  const folder = await newJob();
  // Left by a crash: its number is not used again, for the picture's sake too.
  await mkdir(join(folder, 'voice/takes/scn_01'), { recursive: true });
  await writeFile(join(folder, 'voice/takes/scn_01/take-3.mp4'), 'unlisted');
  const { sourcePath } = await newTake('picture');
  const added = await addTakes(folder, [await newTake('sound', { video: { sourcePath, widthPx: 640, heightPx: 480, pictureCount: 30 } }), await newTake('sound only')]);
  assert.ok('added' in added);
  const [withPicture, without] = await takesOf(folder);
  assert.deepEqual(withPicture?.video, { file: 'voice/takes/scn_01/take-4.mp4', sha256: sha256('picture'), width_px: 640, height_px: 480, picture_count: 30 });
  assert.deepEqual([withPicture?.sha256, withPicture?.number, without?.number, without !== undefined && 'video' in without], [sha256('sound'), 4, 5, false]);
  assert.equal(await readFile(join(folder, 'voice/takes/scn_01/take-4.mp4'), 'utf8'), 'picture');
  assert.equal(await readFile(join(folder, 'voice/takes/scn_01/take-3.mp4'), 'utf8'), 'unlisted');

  const video = { sourcePath: join(scratch, 'nothing'), widthPx: 640, heightPx: 480, pictureCount: 30 };
  await assert.rejects(addTakes(folder, [await newTake('sound', { video })]));
  assert.deepEqual((await readdir(join(folder, 'voice/takes/scn_01'))).sort(), ['take-3.mp4', 'take-4.mp4', 'take-4.wav', 'take-5.wav']);
  assert.equal((await takesOf(folder)).length, 2);
});

test('a takes.json that cannot be used is a problem, never an empty list', async () => {
  const good: Take = { scene_id: 'scn_01', number: 1, file: 'voice/takes/scn_01/take-1.wav', sha256: 'a'.repeat(64), duration_ms: 1000, narration_sha256: 'b'.repeat(64), origin: 'recorded' };
  const video = { file: 'voice/takes/scn_01/take-1.mp4', sha256: 'c'.repeat(64), width_px: 640, height_px: 480, picture_count: 30 };
  const text = (...takes: unknown[]) => JSON.stringify({ format: 'briefrender-takes/1', takes });
  const broken = [
    '{',
    '[]',
    text(good).replace('takes/1', 'takes/2'),
    text(good, good),
    text({ ...good, scene_id: '../x', file: 'voice/takes/../x/take-1.wav' }),
    text({ ...good, file: '../secret.wav' }),
    text({ ...good, file: 'voice/takes/scn_02/take-1.wav' }),
    text({ ...good, file: 'voice/takes/scn_01/take-2.wav' }),
    text({ ...good, file: 'voice/takes/scn_01/take-1.sh' }),
    text({ ...good, duration_ms: 120_001 }),
    text({ ...good, video: { ...video, file: '../secret.mp4' } }),
    text({ ...good, video: { ...video, file: 'voice/takes/scn_01/take-2.mp4' } }),
    text({ ...good, video: { ...video, width_px: 1282 } }),
    text({ ...good, video: { ...video, height_px: 481 } }),
    text({ ...good, video: { ...video, picture_count: 0 } }),
    ' '.repeat(2_000_001),
  ];
  for (const content of broken) {
    const folder = await newJob();
    await writeFile(join(folder, 'takes.json'), content);
    const read = await readTakes(folder);
    assert.ok('problem' in read, content.slice(0, 200));
    assert.match(read.problem, /^takes\.json cannot be used/);
  }
});

test('a takes.json that is a folder, or a link leading outside or nowhere, is a problem', async () => {
  await writeFile(join(scratch, 'outside.json'), JSON.stringify({ format: 'briefrender-takes/1', takes: [] }));
  for (const target of [join(scratch, 'outside.json'), join(scratch, 'nothing.json')]) {
    const folder = await newJob();
    await symlink(target, join(folder, 'takes.json'));
    assert.ok('problem' in (await readTakes(folder)), target);
  }
  const folder = await newJob();
  await mkdir(join(folder, 'takes.json'));
  assert.ok('problem' in (await readTakes(folder)));
});

test('a takes folder that leads outside is refused and nothing is written there', async () => {
  for (const linked of ['voice', 'voice/takes', 'voice/takes/scn_01']) {
    const folder = await newJob();
    const outside = await mkdtemp(join(scratch, 'outside-'));
    await mkdir(join(folder, linked, '..'), { recursive: true });
    await symlink(outside, join(folder, linked));
    const added = await addTakes(folder, [await newTake('one')]);
    assert.ok('problem' in added, linked);
    assert.match(added.problem, /leads outside the job folder/);
    // At most empty folders of ours: no recording, and no takes.json.
    const files = (await readdir(outside, { recursive: true, withFileTypes: true })).filter((entry) => !entry.isDirectory());
    assert.deepEqual(files, []);
    assert.ok(!(await readdir(folder)).includes('takes.json'));
  }
});

test('when takes.json is full, or one of two files cannot be copied, no file is left behind', async () => {
  const folder = await newJob();
  const full = Array.from({ length: MAX_TAKES }, (_, index): Take => ({
    scene_id: 'scn_02', number: index + 1, file: `voice/takes/scn_02/take-${index + 1}.wav`, sha256: 'a'.repeat(64), duration_ms: 1, narration_sha256: 'b'.repeat(64), origin: 'recorded',
  }));
  await writeFile(join(folder, 'takes.json'), JSON.stringify({ format: 'briefrender-takes/1', takes: full }));
  const refused = await addTakes(folder, [await newTake('one')]);
  assert.ok('problem' in refused && /1000 takes/.test(refused.problem), JSON.stringify(refused));
  assert.deepEqual(await readdir(folder), ['takes.json']);

  const other = await newJob();
  await assert.rejects(addTakes(other, [await newTake('one'), await newTake('', { sourcePath: join(scratch, 'nothing') })]));
  assert.deepEqual(await readdir(join(other, 'voice/takes/scn_01')), []);
  assert.deepEqual(await readdir(other), ['voice']);
});

test('takes that are added at the same moment are all listed', async () => {
  const folder = await newJob();
  const newTakes = await Promise.all(['one', 'two', 'three', 'four'].map((content) => newTake(content)));
  await Promise.all(newTakes.map((take) => addTakes(folder, [take])));
  assert.deepEqual((await takesOf(folder)).map((take) => take.number), [1, 2, 3, 4]);
  assert.deepEqual((await readdir(folder)).sort(), ['takes.json', 'voice']);
});

test('while another program holds the list of takes, nothing is added and its lock stays', async () => {
  const folder = await newJob();
  await writeFile(join(folder, 'takes.lock'), '');
  const refused = await addTakes(folder, [await newTake('one')], 60);
  assert.ok('problem' in refused);
  assert.match(refused.problem, /^Another script editor is changing the list of takes.*so nothing was saved.*delete the file takes\.lock/);
  assert.deepEqual(await readdir(folder), ['takes.lock']);
});
