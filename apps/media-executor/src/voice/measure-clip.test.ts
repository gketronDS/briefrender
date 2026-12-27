// Real ffprobe runs on small sound files.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { runNativeProgram } from '../native-program.ts';
import { runTestFfmpeg, toneWav } from '../testing/audio.ts';
import { writeFakeFfprobe } from '../testing/fake-ffmpeg.ts';
import { assertFfmpegInstalled } from '../testing/markers.ts';
import { measureClip } from './measure-clip.ts';

await assertFfmpegInstalled();
const scratch = await mkdtemp(join(tmpdir(), 'briefrender-measure-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

async function measured(name: string): Promise<number> {
  const result = await measureClip(join(scratch, name), name, 'scn_01', 'ffprobe');
  assert.ok('durationMs' in result, JSON.stringify(result));
  return result.durationMs;
}

async function mayBeDamaged(name: string): Promise<boolean> {
  const result = await measureClip(join(scratch, name), name, 'scn_01', 'ffprobe');
  assert.ok('durationMs' in result, JSON.stringify(result));
  return result.mayBeDamaged;
}

// A 6-second recording in one format, whole.
async function writeRecording(name: string): Promise<Buffer> {
  await writeFile(join(scratch, 'source.wav'), toneWav(440, 6000));
  // +faststart puts the index first, so a cut-off M4A can still be opened.
  const options = name.endsWith('.m4a') ? ['-movflags', '+faststart'] : [];
  await runTestFfmpeg(['-y', '-i', `file:${join(scratch, 'source.wav')}`, ...options, `file:${join(scratch, name)}`]);
  return readFile(join(scratch, name));
}

async function issueFor(name: string, ffprobe = 'ffprobe') {
  const result = await measureClip(join(scratch, name), name, 'scn_01', ffprobe);
  assert.ok('issue' in result, JSON.stringify(result));
  return result.issue;
}
const issueCode = async (name: string, ffprobe?: string): Promise<string> => (await issueFor(name, ffprobe)).code;
const issueMessage = async (name: string): Promise<string> => (await issueFor(name)).message;

test('a WAV is measured to the millisecond', async () => {
  await writeFile(join(scratch, 'odd.wav'), toneWav(440, 2337));
  assert.equal(await measured('odd.wav'), 2337);
});

// Without a length header an MP3's length is guessed from its first frames: here 15.2 s for 10 s.
test('a variable-rate MP3 with no length header is measured from its packets', async () => {
  const sources = ['-f', 'lavfi', '-i', 'sine=440:r=44100:d=3', '-f', 'lavfi', '-i', 'anoisesrc=d=7:r=44100:seed=1'];
  await runTestFfmpeg([...sources, '-filter_complex', '[0][1]concat=n=2:v=0:a=1', '-q:a', '5', '-write_xing', '0', `file:${join(scratch, 'vbr.mp3')}`]);
  const durationMs = await measured('vbr.mp3');
  // Its stated length is wrong, which looks the same as a recording that was cut off.
  assert.equal(await mayBeDamaged('vbr.mp3'), true);
  assert.ok(Math.abs(durationMs - 10_000) < 100, String(durationMs));
});

test('a recording that was cut off half way is measured, and marked as maybe damaged', async () => {
  for (const name of ['cut.wav', 'cut.mp3', 'cut.m4a', 'cut.aiff']) {
    const whole = await writeRecording(name);
    assert.equal(await mayBeDamaged(name), false, `whole ${name}`);
    // A whole number of samples, so only the missing end can give the cut away.
    const halfLength = 44 + Math.floor(whole.length / 8) * 4;
    await writeFile(join(scratch, name), whole.subarray(0, halfLength));
    assert.equal(await mayBeDamaged(name), true, name);
    assert.ok((await measured(name)) < 4000, name);
  }
});

test('a recording that cannot be decoded in the middle is marked as maybe damaged', async () => {
  const bytes = await writeRecording('middle.m4a');
  // Overwritten with a fixed pattern of bytes that is not sound.
  for (let index = Math.floor(bytes.length * 0.4); index < bytes.length * 0.6; index += 1) {
    bytes[index] = (index * 7919) & 255;
  }
  await writeFile(join(scratch, 'middle.m4a'), bytes);
  assert.equal(await mayBeDamaged('middle.m4a'), true);
});

// The export plays such a clip from its first sound, so the wait before it is not part of the length.
test('an M4A whose sound starts late is as long as its sound, and is not called damaged', async () => {
  await writeRecording('on-time.m4a');
  const onTime = `file:${join(scratch, 'on-time.m4a')}`;
  await runTestFfmpeg(['-y', '-itsoffset', '3', '-i', onTime, '-c', 'copy', `file:${join(scratch, 'late.m4a')}`]);
  assert.ok(Math.abs((await measured('on-time.m4a')) - 6000) < 50);
  const lateMs = await measured('late.m4a');
  assert.ok(Math.abs(lateMs - 6000) < 50, String(lateMs));
  assert.equal(await mayBeDamaged('late.m4a'), false);
});

test('a clip over 120 seconds is audio_too_long', async () => {
  await writeFile(join(scratch, 'long.wav'), toneWav(0, 121_000, 8000));
  assert.equal(await issueCode('long.wav'), 'audio_too_long');
  assert.match(await issueMessage('long.wav'), /^The audio of scene "scn_01" lasts 121 seconds; /);
});

// Only 130 seconds are looked at, so the true length is not known and no number is made up.
test('a much longer clip is said to last more than 120 seconds', async () => {
  await writeFile(join(scratch, 'hour.wav'), toneWav(0, 3_600_000, 8000));
  assert.match(await issueMessage('hour.wav'), /^The audio of scene "scn_01" lasts more than 120 seconds; one scene's audio can last at most 120 seconds\. /);
});

test('a file that is not sound, or is empty of sound, is clip_unreadable', async () => {
  await writeFile(join(scratch, 'text.wav'), 'not a sound file');
  await writeFile(join(scratch, 'empty.wav'), toneWav(440, 0));
  assert.equal(await issueCode('text.wav'), 'clip_unreadable');
  assert.equal(await issueCode('empty.wav'), 'clip_unreadable');
});

// A concat script names other files to read. Choosing the reader by content, ffprobe opens the
// script whatever it is called; the first check shows that, so the second one means something.
test('a concat script named .mp3 is not followed', async () => {
  await writeFile(join(scratch, 'target.wav'), toneWav(440, 500));
  const script = join(scratch, 'script.mp3');
  await writeFile(script, 'ffconcat version 1.0\nfile target.wav\n');
  const byContent = await runNativeProgram('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', `file:${script}`], { timeoutMs: 60_000 });
  assert.ok(byContent.outcome === 'finished' && byContent.stdout.trim() === 'pcm_s16le', JSON.stringify(byContent));
  assert.equal(await issueCode('script.mp3'), 'clip_unreadable');
});

test('a missing ffprobe is ffprobe_missing', async () => {
  await writeFile(join(scratch, 'one.wav'), toneWav(440, 100));
  assert.equal(await issueCode('one.wav', join(scratch, 'no-such-ffprobe')), 'ffprobe_missing');
});

// Each of these says something about ffprobe or the moment, and nothing about the sound file.
test('an ffprobe that does not work, is stopped or takes too long never makes a good file unreadable', async () => {
  await writeFile(join(scratch, 'good.wav'), toneWav(440, 100));
  const cases: [name: string, body: string, version: string | undefined, code: string, message: RegExp][] = [
    ['cannot load a library', 'exit 127', 'exit 127', 'ffprobe_unusable', /^ffprobe does not work here \(it stopped with exit code 127\)/],
    ['fails like for a bad file', 'exit 1', 'exit 1', 'ffprobe_unusable', /\(it stopped with exit code 1\)/],
    ['killed', 'kill -INT $$', undefined, 'clip_not_measured', /\(ffprobe: it was stopped by SIGINT\)/],
    ['killed inside a wrapper', 'exit 130', undefined, 'clip_not_measured', /\(ffprobe: it stopped with exit code 130\)/],
    ['too slow', 'exec sleep 30', undefined, 'clip_not_measured', /\(ffprobe: it did not finish within 0\.5 seconds\)/],
  ];
  for (const [name, body, version, code, message] of cases) {
    const ffprobe = await writeFakeFfprobe(body, version);
    const result = await measureClip(join(scratch, 'good.wav'), 'good.wav', 'scn_01', ffprobe, 500);
    assert.ok('issue' in result, name);
    assert.equal(result.issue.code, code, name);
    assert.match(result.issue.message, message, name);
  }
});
