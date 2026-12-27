import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { VideoPlan } from '../../../../packages/contracts/src/video-plan.ts';
import { toneWav } from '../testing/audio.ts';
import { writeFakeSay } from '../testing/fake-say.ts';
import { assertFfmpegInstalled } from '../testing/markers.ts';
import { voicePlan } from '../testing/voice-plan.ts';
import { filesDriver } from './files-driver.ts';
import { produceVoice } from './produce-voice.ts';
import type { VoiceRunResult } from './produce-voice.ts';
import { sayDriver } from './say-driver.ts';
import { silenceDriver } from './silence-driver.ts';
import type { VoiceDriver } from './voice-driver.ts';
import { loadVoiceTrack } from './voice-file.ts';
import type { VoiceEntry } from './voice-file.ts';

await assertFfmpegInstalled();
const scratch = await mkdtemp(join(tmpdir(), 'briefrender-voice-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');
const newJob = (): Promise<string> => mkdtemp(join(scratch, 'job-'));
const plan = voicePlan([
  { id: 'scn_01', text: 'Revenue climbs.', duration: 1.237 },
  { id: 'scn_02', text: '  ' },
  { id: 'scn_03', text: 'Costs fall.', duration: 0.5 },
]);

function written(result: VoiceRunResult) {
  assert.ok(result.status === 'written', JSON.stringify(result));
  return result;
}

function issues(result: VoiceRunResult) {
  assert.ok(result.status === 'refused', JSON.stringify(result));
  return result.issues;
}

function counts(result: VoiceRunResult): [made: number, kept: number] {
  const run = written(result);
  return [run.madeCount, run.keptCount];
}

function sayWith(voice: string | null, program: string): VoiceDriver {
  const made = sayDriver(voice, program);
  assert.ok('driver' in made);
  return made.driver;
}

async function readEntries(jobFolder: string): Promise<VoiceEntry[]> {
  const file = JSON.parse(await readFile(join(jobFolder, 'voice.json'), 'utf8')) as { format: string; scenes: VoiceEntry[] };
  assert.equal(file.format, 'briefrender-voice/1');
  return file.scenes;
}

test('silence writes a WAV of the planned length for each scene with narration', async () => {
  const jobFolder = await newJob();
  const run = written(await produceVoice({ jobFolder, plan, driver: silenceDriver() }));
  const file = run.entries[0]?.file ?? '';
  // Named after the scene and the start of its own hash, so a new clip never replaces an old one.
  assert.match(file, /^voice\/silence\/scn_01-[0-9a-f]{12}\.wav$/);
  const bytes = await readFile(join(jobFolder, file));
  // 1.237 s at 44.1 kHz is 54,551 whole samples of 2 bytes, after a 44-byte header.
  assert.equal(bytes.length, 44 + 54_551 * 2);
  assert.ok(bytes.subarray(44).every((value) => value === 0));
  const entries = await readEntries(jobFolder);
  assert.deepStrictEqual(entries.map((entry) => entry.scene_id), ['scn_01', 'scn_03']);
  assert.deepStrictEqual(entries[0], {
    scene_id: 'scn_01',
    file,
    sha256: sha256(bytes),
    duration_ms: 1237,
    driver: 'silence',
    voice: null,
    narration_sha256: sha256('Revenue climbs.'),
  });
});

test('a second run with nothing changed regenerates nothing', async () => {
  const jobFolder = await newJob();
  assert.deepStrictEqual(counts(await produceVoice({ jobFolder, plan, driver: silenceDriver() })), [2, 0]);
  const clipPath = join(jobFolder, (await readEntries(jobFolder))[0]?.file ?? '');
  const voiceJson = await readFile(join(jobFolder, 'voice.json'));
  const before = await stat(clipPath);
  assert.deepStrictEqual(counts(await produceVoice({ jobFolder, plan, driver: silenceDriver() })), [0, 2]);
  const after = await stat(clipPath);
  // A rewritten file would be a new one (it is renamed into place).
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.deepStrictEqual(await readFile(join(jobFolder, 'voice.json')), voiceJson);
});

test('only the scene whose narration or file changed is made again', async () => {
  const jobFolder = await newJob();
  written(await produceVoice({ jobFolder, plan, driver: silenceDriver() }));
  const edited = structuredClone(plan);
  Object.assign(edited.scenes[2]?.narration ?? {}, { text: 'Costs fall fast.' });
  assert.deepStrictEqual(counts(await produceVoice({ jobFolder, plan: edited, driver: silenceDriver() })), [1, 1]);
  await writeFile(join(jobFolder, (await readEntries(jobFolder))[0]?.file ?? ''), 'damaged');
  assert.deepStrictEqual(counts(await produceVoice({ jobFolder, plan: edited, driver: silenceDriver() })), [1, 1]);
});

test('another driver or another voice makes every scene again', async () => {
  const jobFolder = await newJob();
  const fake = await writeFakeSay(await mkdtemp(join(scratch, 'say-')));
  written(await produceVoice({ jobFolder, plan, driver: silenceDriver() }));
  assert.deepStrictEqual(counts(await produceVoice({ jobFolder, plan, driver: sayWith('Alex', fake.program) })), [2, 0]);
  assert.deepStrictEqual(counts(await produceVoice({ jobFolder, plan, driver: sayWith('Alex', fake.program) })), [0, 2]);
  assert.deepStrictEqual(counts(await produceVoice({ jobFolder, plan, driver: sayWith('Samantha', fake.program) })), [2, 0]);
});

// Otherwise render would refuse the entry, say to run voice again, and voice would keep it.
test('an entry whose recorded length is over the limit is measured again', async () => {
  const jobFolder = await newJob();
  written(await produceVoice({ jobFolder, plan, driver: silenceDriver() }));
  const text = await readFile(join(jobFolder, 'voice.json'), 'utf8');
  await writeFile(join(jobFolder, 'voice.json'), text.replace('"duration_ms": 1237', '"duration_ms": 999999'));
  assert.deepStrictEqual(counts(await produceVoice({ jobFolder, plan, driver: silenceDriver() })), [1, 1]);
  assert.equal((await readEntries(jobFolder))[0]?.duration_ms, 1237);
});

test('an unusable voice.json is replaced, not trusted and not an error', async () => {
  const jobFolder = await newJob();
  await writeFile(join(jobFolder, 'voice.json'), '{"format": NaN}');
  assert.deepStrictEqual(counts(await produceVoice({ jobFolder, plan, driver: silenceDriver() })), [2, 0]);
  assert.equal((await readEntries(jobFolder)).length, 2);
});

test('say gets the text in a file and the voice by name, never the text as an argument', async () => {
  const jobFolder = await newJob();
  const fake = await writeFakeSay(await mkdtemp(join(scratch, 'say-')));
  const text = '-o /etc/passwd "quoted" $(id) [[slnc 9000]]';
  const spoken = voicePlan([{ id: 'scn_01', text }]);
  const run = written(await produceVoice({ jobFolder, plan: spoken, driver: sayWith('Eddy (English (US))', fake.program) }));
  assert.match(run.entries[0]?.file ?? '', /^voice\/say\/scn_01-[0-9a-f]{12}\.aiff$/);
  assert.deepStrictEqual([run.entries[0]?.duration_ms, run.entries[0]?.voice], [1250, 'Eddy (English (US))']);
  const runs = await fake.recordedRuns();
  assert.equal(runs.length, 1);
  const args = runs[0] ?? [];
  assert.deepStrictEqual([args[0], args[1], args[2], args[4]], ['-v', 'Eddy (English (US))', '-f', '-o']);
  assert.equal(args.length, 6);
  assert.ok(args[5]?.endsWith('.aiff'));
  assert.ok(args.every((arg) => !arg.includes('passwd')));
  // `say` obeys commands written in [[...]]; the brackets are parted so they are only read.
  assert.equal(await fake.spokenText(), '-o /etc/passwd "quoted" $(id) [ [slnc 9000]]');
  assert.deepStrictEqual((await readdir(join(jobFolder, 'voice/say'))).map((name) => `voice/say/${name}`), [run.entries[0]?.file]);
});

test('say without a voice name passes no -v', async () => {
  const jobFolder = await newJob();
  const fake = await writeFakeSay(await mkdtemp(join(scratch, 'say-')));
  written(await produceVoice({ jobFolder, plan: voicePlan([{ id: 'scn_01', text: 'Hi.' }]), driver: sayWith(null, fake.program) }));
  assert.deepStrictEqual((await fake.recordedRuns())[0]?.filter((arg) => arg.startsWith('-')), ['-f', '-o']);
});

test('a voice name outside the allowed characters is refused before anything runs', () => {
  for (const voice of ['', 'a'.repeat(65), 'Alex;id', 'Alex\n', '../Alex', '-o', ' Alex', 'Ale\u202ex', '\u0301Alex', '声'.repeat(65)]) {
    const made = sayDriver(voice);
    assert.ok('issue' in made && made.issue.code === 'voice_name_invalid', voice);
  }
});

test('a Mac voice with an accented name is accepted, in either way of writing the accent', () => {
  for (const voice of ['Amélie', 'Ame\u0301lie', 'Zoë (Premium)', 'Tünde', '美佳']) {
    assert.ok('driver' in sayDriver(voice), voice);
  }
});

test('a missing or failing say program is a typed refusal and leaves no voice.json', async () => {
  const jobFolder = await newJob();
  const missing = issues(await produceVoice({ jobFolder, plan, driver: sayWith(null, join(scratch, 'no-such-say')) }));
  // It stops the run: one issue, not one per scene.
  assert.deepStrictEqual(missing.map((issue) => issue.code), ['say_missing']);
  const failing = await writeFakeSay(await mkdtemp(join(scratch, 'say-')), 'echo "Voice not found." >&2; exit 1');
  const failed = issues(await produceVoice({ jobFolder, plan, driver: sayWith(null, failing.program) }));
  assert.equal(failed[0]?.message, 'Scene "scn_01": the say program did not make its audio ("Voice not found.").');
  const silent = await writeFakeSay(await mkdtemp(join(scratch, 'say-')), 'exit 0');
  assert.equal(issues(await produceVoice({ jobFolder, plan, driver: sayWith(null, silent.program) }))[0]?.code, 'say_failed');
  assert.deepStrictEqual((await readdir(jobFolder)).filter((name) => name === 'voice.json'), []);
});

// Speaks louder or softer by the voice name, and fails on one text.
const VOICES_DIFFER = 'if grep -q fails "$text"; then exit 1; fi; cp "$HERE/speech.aiff" "$out"; printf "%s" "$HERE" >> "$out"';

test('a failed run leaves the earlier voice track whole, and no files of its own', async () => {
  const jobFolder = await newJob();
  const first = await writeFakeSay(await mkdtemp(join(scratch, 'say-')), VOICES_DIFFER);
  const second = await writeFakeSay(await mkdtemp(join(scratch, 'say-')), VOICES_DIFFER);
  written(await produceVoice({ jobFolder, plan, driver: sayWith('Alex', first.program) }));
  const filesBefore = await readdir(join(jobFolder, 'voice/say'));
  const failing = structuredClone(plan);
  Object.assign(failing.scenes[2]?.narration ?? {}, { text: 'This fails.' });
  issues(await produceVoice({ jobFolder, plan: failing, driver: sayWith('Samantha', second.program) }));
  assert.equal((await loadVoiceTrack(jobFolder, plan)).status, 'ready');
  assert.deepStrictEqual(await readdir(join(jobFolder, 'voice/say')), filesBefore);
});

test('a run that succeeds removes the clips it replaced, but never a recording', async () => {
  const jobFolder = await newJob();
  const first = await writeFakeSay(await mkdtemp(join(scratch, 'say-')), VOICES_DIFFER);
  const second = await writeFakeSay(await mkdtemp(join(scratch, 'say-')), VOICES_DIFFER);
  written(await produceVoice({ jobFolder, plan, driver: sayWith('Alex', first.program) }));
  const run = written(await produceVoice({ jobFolder, plan, driver: sayWith('Samantha', second.program) }));
  const left = await readdir(join(jobFolder, 'voice/say'));
  assert.deepStrictEqual(left.map((name) => `voice/say/${name}`).sort(), run.entries.map((entry) => entry.file).sort());
  // A voice.json that calls a recording a say clip must not get it deleted.
  await writeFile(join(jobFolder, 'voice/scn_01.wav'), toneWav(440, 900));
  const text = await readFile(join(jobFolder, 'voice.json'), 'utf8');
  await writeFile(join(jobFolder, 'voice.json'), text.replace(run.entries[0]?.file ?? '', 'voice/scn_01.wav'));
  written(await produceVoice({ jobFolder, plan, driver: silenceDriver() }));
  assert.ok((await readdir(join(jobFolder, 'voice'))).includes('scn_01.wav'));
});

test('files finds the supplied clips and never changes them', async () => {
  const jobFolder = await newJob();
  await mkdir(join(jobFolder, 'voice'));
  const first = toneWav(440, 900);
  await writeFile(join(jobFolder, 'voice/scn_01.wav'), first);
  const oneMissing = issues(await produceVoice({ jobFolder, plan, driver: filesDriver() }));
  assert.deepStrictEqual(oneMissing.map((issue) => [issue.code, issue.sceneId]), [['clip_not_supplied', 'scn_03']]);
  await writeFile(join(jobFolder, 'voice/scn_03.wav'), toneWav(440, 700));
  const run = written(await produceVoice({ jobFolder, plan, driver: filesDriver() }));
  assert.deepStrictEqual(run.entries.map((entry) => [entry.file, entry.duration_ms]), [['voice/scn_01.wav', 900], ['voice/scn_03.wav', 700]]);
  assert.deepStrictEqual(await readFile(join(jobFolder, 'voice/scn_01.wav')), first);
  // Trying silence afterwards leaves the supplied recording alone.
  written(await produceVoice({ jobFolder, plan, driver: silenceDriver() }));
  assert.deepStrictEqual(await readFile(join(jobFolder, 'voice/scn_01.wav')), first);
});

test('two clips for one scene are refused rather than chosen between', async () => {
  const jobFolder = await newJob();
  await mkdir(join(jobFolder, 'voice'));
  await writeFile(join(jobFolder, 'voice/scn_01.wav'), toneWav(440, 100));
  await writeFile(join(jobFolder, 'voice/scn_01.mp3'), 'x');
  const found = issues(await produceVoice({ jobFolder, plan: voicePlan([{ id: 'scn_01', text: 'Hi.' }]), driver: filesDriver() }));
  assert.equal(found[0]?.message, 'Scene "scn_01": more than one audio file was supplied (voice/scn_01.wav, voice/scn_01.mp3); keep one.');
});

test('a recording of an unsupported type is named, not reported as missing', async () => {
  for (const name of ['scn_01.ogg', 'scn_01.flac', 'scn_01.WAV', 'SCN_01.wav']) {
    const jobFolder = await newJob();
    await mkdir(join(jobFolder, 'voice'));
    await writeFile(join(jobFolder, 'voice', name), 'x');
    // Not this scene's recording, so it is not mentioned.
    await writeFile(join(jobFolder, 'voice/scn_010.ogg'), 'x');
    const found = issues(await produceVoice({ jobFolder, plan: voicePlan([{ id: 'scn_01', text: 'Hi.' }]), driver: filesDriver() }));
    assert.deepStrictEqual(found, [
      {
        code: 'clip_unsupported',
        sceneId: 'scn_01',
        message: `Scene "scn_01": its recording "voice/${name}" cannot be used; supply a .wav, .m4a, .mp3 or .aiff file named like voice/scn_01.wav, with the same capital and small letters.`,
      },
    ]);
  }
});

test('a second recording for a scene already recorded is refused, not passed over', async () => {
  const jobFolder = await newJob();
  const onePlan = voicePlan([{ id: 'scn_01', text: 'Hi.' }]);
  await mkdir(join(jobFolder, 'voice'));
  await writeFile(join(jobFolder, 'voice/scn_01.wav'), toneWav(440, 500));
  assert.deepStrictEqual(counts(await produceVoice({ jobFolder, plan: onePlan, driver: filesDriver() })), [1, 0]);
  assert.deepStrictEqual(counts(await produceVoice({ jobFolder, plan: onePlan, driver: filesDriver() })), [0, 1]);
  await writeFile(join(jobFolder, 'voice/scn_01.m4a'), 'a new take');
  const found = issues(await produceVoice({ jobFolder, plan: onePlan, driver: filesDriver() }));
  assert.deepStrictEqual(found.map((issue) => issue.message), ['Scene "scn_01": more than one audio file was supplied (voice/scn_01.wav, voice/scn_01.m4a); keep one.']);
});

async function codesFor(badPlan: VideoPlan): Promise<string[]> {
  return issues(await produceVoice({ jobFolder: await newJob(), plan: badPlan, driver: silenceDriver() })).map((issue) => issue.code);
}

test('a plan that cannot be spoken is refused', async () => {
  assert.deepStrictEqual(await codesFor(voicePlan([{ id: 'scn_01', text: ' ' }])), ['no_narration']);
  assert.deepStrictEqual(await codesFor(voicePlan([{ id: '../../evil', text: 'Hi.' }])), ['scene_id_unusable']);
  assert.deepStrictEqual(await codesFor(voicePlan([{ id: 'a', text: 'Hi.' }, { id: 'A', text: 'Hi.' }])), ['scene_id_unusable']);
  assert.deepStrictEqual(await codesFor(voicePlan([{ id: 'a', text: 'Hi.', duration: 0 }])), ['planned_length_unusable']);
  assert.deepStrictEqual(await codesFor(voicePlan([{ id: 'a', text: 'Hi.', duration: 1e300 }])), ['planned_length_unusable']);
  const many = Array.from({ length: 61 }, (_, index) => ({ id: `s${index}`, text: 'Hi.' }));
  assert.deepStrictEqual(await codesFor(voicePlan(many)), ['too_many_scenes']);
});

test('a voice folder that is a symlink out of the job folder is not written through', async () => {
  const jobFolder = await newJob();
  const outside = await mkdtemp(join(scratch, 'outside-'));
  await symlink(outside, join(jobFolder, 'voice'));
  const found = issues(await produceVoice({ jobFolder, plan, driver: silenceDriver() }));
  assert.deepStrictEqual(found.map((issue) => issue.code), ['voice_folder_outside']);
  assert.deepStrictEqual(await readdir(outside), []);
});
