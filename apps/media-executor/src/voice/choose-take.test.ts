// Putting a take in use: the bytes that end up in voice/, what voice.json says, and that no
// recording of a person is ever lost.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, open, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { runTestFfmpeg, toneWav } from '../testing/audio.ts';
import { writeFakeFfprobe } from '../testing/fake-ffmpeg.ts';
import { voicePlan } from '../testing/voice-plan.ts';
import { chooseTake, clearRecording } from './choose-take.ts';
import type { TakeProblem, TakeWork } from './choose-take.ts';
import { filesDriver } from './files-driver.ts';
import { produceVoice } from './produce-voice.ts';
import { silenceDriver } from './silence-driver.ts';
import { addTakes, readTakes } from './takes.ts';
import type { NewTake, Take } from './takes.ts';
import { loadVoiceTrack, narrationSha256 } from './voice-file.ts';

const scratch = await realpath(await mkdtemp(join(tmpdir(), 'briefrender-choose-take-')));
after(() => rm(scratch, { recursive: true, force: true }));
const plan = voicePlan([{ id: 'scn_01', text: 'Revenue climbs.' }, { id: 'scn_02', text: 'Costs fall.' }, { id: 'scn_03', text: '' }]);
const [first, second] = plan.scenes as [TakeWork['plan']['scenes'][number], TakeWork['plan']['scenes'][number]];
const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');
const m4a = join(scratch, 'own.m4a');
await runTestFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=300:duration=1', '-c:a', 'aac', `file:${m4a}`]);

async function newWork(): Promise<TakeWork> {
  return { realJobFolder: await mkdtemp(join(scratch, 'job-')), plan, ffprobe: 'ffprobe' };
}

async function takesOf(work: TakeWork): Promise<Take[]> {
  const read = await readTakes(work.realJobFolder);
  assert.ok('takes' in read, JSON.stringify(read));
  return read.takes;
}

async function record(work: TakeWork, content: Buffer, sceneId = 'scn_01', change: Partial<NewTake> = {}): Promise<void> {
  const sourcePath = join(await mkdtemp(join(scratch, 'source-')), 'recording');
  await writeFile(sourcePath, content);
  const words = plan.scenes.find((scene) => scene.id === sceneId)?.narration.text ?? '';
  await addTakes(work.realJobFolder, [{ sceneId, sourcePath, extension: '.wav', durationMs: 1000, narrationSha256: narrationSha256(words), origin: 'recorded', ...change }]);
}

async function put(work: TakeWork, path: string, content: Buffer | string): Promise<void> {
  await mkdir(dirname(join(work.realJobFolder, path)), { recursive: true });
  await writeFile(join(work.realJobFolder, path), content);
}

const read = (work: TakeWork, path: string): Promise<Buffer> => readFile(join(work.realJobFolder, path));
const entriesOf = async (work: TakeWork): Promise<any[]> => JSON.parse((await read(work, 'voice.json')).toString()).scenes;
// The files in voice/ itself, without its folders.
async function voiceFiles(work: TakeWork): Promise<string[]> {
  const found = await readdir(join(work.realJobFolder, 'voice'), { withFileTypes: true });
  return found.filter((entry) => !entry.isDirectory()).map((entry) => entry.name).sort();
}

// Every file of the job with its content, to show that a refusal changed nothing.
async function snapshot(work: TakeWork): Promise<Record<string, string>> {
  const found = await readdir(work.realJobFolder, { recursive: true, withFileTypes: true });
  const files = found.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort();
  return Object.fromEntries(await Promise.all(files.map(async (path) => [path, sha256(await readFile(path))])));
}

function assertProblem(result: TakeProblem, expected: RegExp): void {
  assert.match(result?.problem ?? 'nothing was refused', expected);
}

test('take 1, then 2, then 1 again: the exact bytes each time, and no new takes', async () => {
  const work = await newWork();
  const tones = [toneWav(300, 1000), toneWav(500, 1200)];
  for (const tone of tones) {
    await record(work, tone);
  }
  for (const number of [1, 2, 1]) {
    assert.equal(await chooseTake(work, first, number, false), null);
    const bytes = tones[number - 1] as Buffer;
    assert.ok((await read(work, 'voice/scn_01.wav')).equals(bytes));
    assert.deepEqual(await voiceFiles(work), ['scn_01.wav']);
    const [entry, ...others] = await entriesOf(work);
    assert.deepEqual([entry.file, entry.sha256, entry.driver, entry.duration_ms, others.length], ['voice/scn_01.wav', sha256(bytes), 'files', number === 1 ? 1000 : 1200, 0]);
  }
  assert.equal((await takesOf(work)).length, 2);
});

test("a person's own files become takes before they are replaced, and can be used again", async () => {
  const work = await newWork();
  const own = await readFile(m4a);
  await put(work, 'voice/scn_01.m4a', own);
  await put(work, 'voice/scn_01.wav', toneWav(700, 900));
  await record(work, toneWav(300, 1000));
  assert.equal(await chooseTake(work, first, 1, false), null);
  assert.deepEqual(await voiceFiles(work), ['scn_01.wav']);
  assert.deepEqual((await takesOf(work)).map((take) => [take.number, take.file, take.origin]), [
    [1, 'voice/takes/scn_01/take-1.wav', 'recorded'],
    [2, 'voice/takes/scn_01/take-2.wav', 'added'],
    [3, 'voice/takes/scn_01/take-3.m4a', 'added'],
  ]);
  assert.ok((await read(work, 'voice/takes/scn_01/take-3.m4a')).equals(own));

  // It keeps its own ending: as .wav it could not be read.
  assert.equal(await chooseTake(work, first, 3, false), null);
  assert.deepEqual(await voiceFiles(work), ['scn_01.m4a']);
  assert.ok((await read(work, 'voice/scn_01.m4a')).equals(own));
  assert.equal((await entriesOf(work))[0].file, 'voice/scn_01.m4a');
  assert.equal((await takesOf(work)).length, 3);
});

test('a recording whose take was changed or deleted is kept again', async () => {
  const takePath = (work: TakeWork): string => join(work.realJobFolder, 'voice/takes/scn_01/take-1.wav');
  const damages = [
    (work: TakeWork) => rm(takePath(work)),
    (work: TakeWork) => writeFile(takePath(work), 'x'),
    // The recording in voice/ is then the only copy, although the take seems to be there.
    async (work: TakeWork) => {
      await rm(takePath(work));
      await symlink(join(work.realJobFolder, 'voice/scn_01.wav'), takePath(work));
    },
  ];
  for (const damage of damages) {
    const work = await newWork();
    await record(work, toneWav(300, 1000));
    await record(work, toneWav(500, 1000));
    assert.equal(await chooseTake(work, first, 1, false), null);
    await damage(work);
    assert.equal(await chooseTake(work, first, 2, false), null);
    assert.ok((await read(work, 'voice/takes/scn_01/take-3.wav')).equals(toneWav(300, 1000)));
  }
});

test('a take that is not what it was, or does not exist, is refused and nothing changes', async () => {
  const work = await newWork();
  await record(work, toneWav(300, 1000));
  await record(work, toneWav(500, 1000));
  await record(work, toneWav(600, 1000));
  assert.equal(await chooseTake(work, first, 1, false), null);
  await put(work, 'voice/takes/scn_01/take-2.wav', toneWav(900, 1000));
  await rm(join(work.realJobFolder, 'voice/takes/scn_01/take-3.wav'));
  const before = await snapshot(work);
  assertProblem(await chooseTake(work, first, 2, false), /take-2\.wav is no longer the recording/);
  assertProblem(await chooseTake(work, first, 3, false), /take-3\.wav is missing/);
  assertProblem(await chooseTake(work, first, 4, false), /has no take 4/);
  assertProblem(await chooseTake(work, second, 1, false), /has no take 1/);
  assertProblem(await chooseTake({ ...work, ffprobe: join(scratch, 'none') }, first, 1, false), /ffprobe was not found/);
  assert.deepEqual(await snapshot(work), before);
});

test('a take of other words is used only when that is accepted', async () => {
  const work = await newWork();
  await record(work, toneWav(300, 1000));
  const changed = { ...first, narration: { ...first.narration, text: 'Other words.' } };
  assertProblem(await chooseTake(work, changed, 1, false), /recorded for other words/);
  assert.equal(await chooseTake(work, changed, 1, true), null);
  assert.equal((await entriesOf(work))[0].narration_sha256, narrationSha256('Other words.'));
});

test("the kept copy and the list are on the disk before a person's own file is removed", async (t) => {
  const work = await newWork();
  const ownPath = join(work.realJobFolder, 'voice/scn_01.m4a');
  await put(work, 'voice/scn_01.m4a', await readFile(m4a));

  // Which files were written through to the disk while the person's own one was still there.
  const syncedInTime = new Set<number>();
  const anyFile = await open(m4a);
  const { sync } = anyFile;
  t.mock.method(Object.getPrototypeOf(anyFile), 'sync', async function (this: FileHandle) {
    if (existsSync(ownPath)) {
      syncedInTime.add((await this.stat()).ino);
    }
    return sync.call(this);
  });
  await anyFile.close();
  assert.equal(await clearRecording(work, first), null);

  assert.deepEqual(await voiceFiles(work), []);
  for (const path of ['voice/takes/scn_01/take-1.m4a', 'takes.json', 'voice/takes/scn_01', '.']) {
    const { ino } = await stat(join(work.realJobFolder, path));
    assert.ok(syncedInTime.has(ino), path);
  }
});

test('what a killed program left behind while it used a take is removed, and nothing else', async () => {
  const work = await newWork();
  await record(work, toneWav(300, 1000));
  await put(work, 'voice/.take-0123456789ab.tmp', 'left behind');
  await put(work, 'voice/.take-notes.tmp', 'mine');
  await mkdir(join(work.realJobFolder, 'voice/.take-ba9876543210.tmp'));
  assert.equal(await chooseTake(work, first, 1, false), null);
  assert.deepEqual(await voiceFiles(work), ['.take-notes.tmp', 'scn_01.wav']);
});

test('damage that was found when a take was saved is said again whenever it is used', async () => {
  const work = await newWork();
  await record(work, toneWav(300, 1000), 'scn_01', { maybeDamaged: true });
  await record(work, toneWav(500, 1000));
  assert.deepEqual((await takesOf(work)).map((take) => take.maybe_damaged), [true, undefined]);
  for (const [number, expected] of [[1, true], [2, undefined], [1, true]] as const) {
    assert.equal(await chooseTake(work, first, number, false), null);
    assert.equal((await entriesOf(work))[0].maybe_damaged, expected);
  }

  // An own file that ends too early, kept as a take. Its bytes still show the damage.
  const own = await newWork();
  await put(own, 'voice/scn_01.wav', toneWav(300, 1000).subarray(0, 60_000));
  assert.equal(await clearRecording(own, first), null);
  assert.deepEqual((await takesOf(own)).map((take) => take.maybe_damaged), [true]);
});

test('a recording that another program is still writing is neither replaced nor removed', async () => {
  // Measuring comes after the recording was hashed, so a stand-in for ffprobe can write to it then.
  const measuringWrites = (path: string): Promise<string> => writeFakeFfprobe(`printf 'more' >> '${path}'\nexec "$REAL" "$@"`);
  const expected = /recording voice\/scn_01\.\w+ was changed by another program just now.*Try again/;

  const copied = await newWork();
  await record(copied, toneWav(300, 1000));
  await put(copied, 'voice/scn_01.wav', toneWav(500, 1000));
  const growing = join(copied.realJobFolder, 'voice/scn_01.wav');
  assertProblem(await chooseTake({ ...copied, ffprobe: await measuringWrites(growing) }, first, 1, false), expected);
  assert.equal((await takesOf(copied)).length, 1);
  assert.deepEqual(await voiceFiles(copied), ['scn_01.wav']);

  // This one was a take already, and is written to while the other is kept.
  const known = await newWork();
  await record(known, toneWav(300, 1000));
  await put(known, 'voice/scn_01.wav', toneWav(300, 1000));
  await put(known, 'voice/scn_01.m4a', await readFile(m4a));
  const changing = join(known.realJobFolder, 'voice/scn_01.wav');
  assertProblem(await clearRecording({ ...known, ffprobe: await measuringWrites(changing) }, first), expected);
  assert.deepEqual(await voiceFiles(known), ['scn_01.m4a', 'scn_01.wav']);
});

test('a recording that cannot be kept is not replaced', async () => {
  const outside = join(scratch, 'outside.mp3');
  await writeFile(outside, 'mine');
  const obstacles: [(work: TakeWork) => Promise<void>, RegExp][] = [
    [(work) => symlink(outside, join(work.realJobFolder, 'voice/scn_01.mp3')), /leads outside/],
    [(work) => symlink(join(scratch, 'nothing'), join(work.realJobFolder, 'voice/scn_01.mp3')), /cannot be read/],
    [(work) => put(work, 'voice/scn_01.mp3', 'not sound'), /not sound of at most 120 seconds/],
    [(work) => put(work, 'voice/scn_01.wav', toneWav(0, 121_000, 8_000)), /not sound of at most 120 seconds/],
    [(work) => put(work, 'voice.json', '{'), /^voice\.json is not a voice file/],
    [(work) => put(work, 'takes.json', '{'), /^takes\.json cannot be used/],
  ];
  for (const [obstruct, expected] of obstacles) {
    const work = await newWork();
    await record(work, toneWav(300, 1000));
    await obstruct(work);
    const before = await snapshot(work);
    assertProblem(await chooseTake(work, first, 1, false), expected);
    assertProblem(await clearRecording(work, first), expected);
    assert.deepEqual(await snapshot(work), before);
    assert.equal(await readFile(outside, 'utf8'), 'mine');
  }
});

test('one recorded scene of several: the others keep their entries, or wait for theirs', async () => {
  const work = await newWork();
  await record(work, toneWav(300, 1000));
  assert.equal(await chooseTake(work, first, 1, false), null);
  assert.match(JSON.stringify(await loadVoiceTrack(work.realJobFolder, plan)), /scn_02.*narration but no audio/);

  await record(work, toneWav(500, 1000), 'scn_02');
  assert.equal(await chooseTake(work, second, 1, false), null);
  assert.equal((await loadVoiceTrack(work.realJobFolder, plan)).status, 'ready');

  // Silence for all, then the recording for one: only that entry changes, and only its silence goes.
  await produceVoice({ jobFolder: work.realJobFolder, plan, driver: silenceDriver() });
  const [silentFirst, silentSecond] = await entriesOf(work);
  await put(work, 'voice.json', JSON.stringify({ format: 'briefrender-voice/1', scenes: [silentSecond, silentFirst, { ...silentFirst, scene_id: 'gone' }] }));
  assert.equal(await chooseTake(work, first, 1, false), null);
  const entries = await entriesOf(work);
  assert.deepEqual(entries.map((entry) => [entry.scene_id, entry.driver]), [['scn_01', 'files'], ['scn_02', 'silence']]);
  assert.deepEqual(entries[1], silentSecond);
  assert.deepEqual(await readdir(join(work.realJobFolder, 'voice/silence')), [silentSecond.file.split('/').at(-1)]);
});

test('after clearing, the scene has no audio and every recording is a take', async () => {
  const work = await newWork();
  await put(work, 'voice/scn_01.wav', toneWav(300, 1000));
  await put(work, 'voice/scn_02.wav', toneWav(500, 1000));
  const produced = await produceVoice({ jobFolder: work.realJobFolder, plan, driver: filesDriver() });
  assert.equal(produced.status, 'written');
  const [, secondEntry] = await entriesOf(work);
  // The words change afterwards, so the take is not for the present ones.
  const changed = { ...first, narration: { ...first.narration, text: 'Other words.' } };
  assert.equal(await clearRecording(work, changed), null);
  assert.deepEqual(await voiceFiles(work), ['scn_02.wav']);
  assert.deepEqual(await entriesOf(work), [secondEntry]);
  const [take] = await takesOf(work);
  assert.deepEqual([take?.origin, take?.narration_sha256], ['added', narrationSha256('Revenue climbs.')]);
  assert.ok((await read(work, take?.file ?? '')).equals(toneWav(300, 1000)));
  // Again: there is nothing left to do.
  const before = await snapshot(work);
  assert.equal(await clearRecording(work, first), null);
  assert.deepEqual(await snapshot(work), before);
});

test('clearing leaves audio that was made, and frees a scene whose recording is gone', async () => {
  const silent = await newWork();
  await produceVoice({ jobFolder: silent.realJobFolder, plan, driver: silenceDriver() });
  const before = await snapshot(silent);
  assert.equal(await clearRecording(silent, first), null);
  assert.deepEqual(await snapshot(silent), before);

  const work = await newWork();
  await record(work, toneWav(300, 1000));
  assert.equal(await chooseTake(work, first, 1, false), null);
  await rm(join(work.realJobFolder, 'voice/scn_01.wav'));
  assert.equal(await clearRecording(work, first), null);
  assert.equal((await loadVoiceTrack(work.realJobFolder, plan)).status, 'absent');
});

test('when the last scene with audio is cleared, voice.json goes, so that render makes a silent video', async () => {
  const work = await newWork();
  await produceVoice({ jobFolder: work.realJobFolder, plan, driver: silenceDriver() });
  const [silence] = await entriesOf(work);
  await record(work, toneWav(300, 1000));
  assert.equal(await chooseTake(work, first, 1, false), null);
  // Beside the recording only an entry of a scene that the plan no longer has.
  const [recorded] = await entriesOf(work);
  await put(work, 'voice/silence/gone.wav', toneWav(300, 1000));
  await put(work, 'voice.json', JSON.stringify({ format: 'briefrender-voice/1', scenes: [recorded, { ...silence, scene_id: 'gone', file: 'voice/silence/gone.wav' }] }));
  assert.equal(await clearRecording(work, first), null);
  assert.ok(!(await readdir(work.realJobFolder)).includes('voice.json'));
  assert.equal((await loadVoiceTrack(work.realJobFolder, plan)).status, 'absent');
  assert.ok(!(await readdir(join(work.realJobFolder, 'voice/silence'))).includes('gone.wav'));
  assert.equal((await takesOf(work)).length, 1);
});
