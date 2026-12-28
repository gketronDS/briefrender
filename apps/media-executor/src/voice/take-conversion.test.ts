// Turning what a browser records into a WAV that the voice step reads.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { runTestFfmpeg } from '../testing/audio.ts';
import { writeFakeFfmpeg } from '../testing/fake-ffmpeg.ts';
import { convertRecording } from './take-conversion.ts';
import type { RecordingDemuxer } from './take-conversion.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-convert-'));
after(() => rm(scratch, { recursive: true, force: true }));
const tools = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' };

let fileCount = 0;
const newPath = (): string => join(scratch, `file-${(fileCount += 1)}`);

async function recording(seconds: number, output: string[]): Promise<string> {
  const path = newPath();
  await runTestFfmpeg(['-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`, ...output, `file:${path}`]);
  return path;
}

const convert = (path: string, demuxer: RecordingDemuxer, change: Partial<typeof tools> = {}) => convertRecording('scn_01', path, demuxer, newPath(), { ...tools, ...change });

test('webm, ogg and mp4 become a 48 kHz mono 16-bit WAV of the same length', async () => {
  const opus = ['-c:a', 'libopus'];
  const cases: [RecordingDemuxer, string[]][] = [
    // '-live 1' leaves the length out, as a browser does.
    ['matroska', [...opus, '-live', '1', '-f', 'webm']],
    ['ogg', [...opus, '-ac', '2', '-f', 'ogg']],
    ['mov', ['-c:a', 'aac', '-ar', '44100', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4']],
  ];
  for (const [demuxer, output] of cases) {
    const wavPath = newPath();
    const converted = await convertRecording('scn_01', await recording(1.5, output), demuxer, wavPath, tools);
    assert.ok('durationMs' in converted, JSON.stringify(converted));
    assert.ok(Math.abs(converted.durationMs - 1500) < 60, `${demuxer}: ${converted.durationMs}`);
    assert.equal(converted.mayBeDamaged, false);
    const header = (await readFile(wavPath)).subarray(0, 44);
    assert.deepEqual([header.toString('latin1', 0, 4), header.readUInt16LE(20), header.readUInt16LE(22), header.readUInt32LE(24), header.readUInt16LE(34)], ['RIFF', 1, 1, 48_000, 16]);
  }
});

test('too long, too short, or no recording of sound is refused', async () => {
  const webm = (seconds: number) => recording(seconds, ['-c:a', 'libopus', '-b:a', '6k', '-f', 'webm']);
  const text = newPath();
  await writeFile(text, '#EXTM3U\nhttp://127.0.0.1:1/x\n');
  const empty = newPath();
  await writeFile(empty, '');
  const picture = newPath();
  await runTestFfmpeg(['-f', 'lavfi', '-i', 'color=size=16x16:duration=1', '-c:v', 'libx264', '-f', 'mp4', `file:${picture}`]);
  const cases: [string, RecordingDemuxer, RegExp][] = [
    [await webm(121), 'matroska', /lasts 121(\.\d+)? seconds.*at most 120/],
    [await webm(300), 'matroska', /lasts more than 120 seconds/],
    [await webm(0.1), 'matroska', /shorter than 0\.3 seconds/],
    [text, 'matroska', /could not be read as sound/],
    [empty, 'ogg', /could not be read as sound/],
    [picture, 'mov', /could not be read as sound/],
    // Not what it was said to be: the format is never guessed.
    [await webm(1), 'mov', /could not be read as sound/],
  ];
  for (const [path, demuxer, expected] of cases) {
    const refused = await convert(path, demuxer);
    assert.ok('problem' in refused, `${expected}`);
    assert.match(refused.problem, expected);
    assert.doesNotMatch(refused.problem, new RegExp(scratch));
  }
});

test('a missing program, and one that fails or never ends, is one sentence', async () => {
  const cases: [Partial<typeof tools>, RegExp][] = [
    [{ ffmpeg: join(scratch, 'none') }, /^FFmpeg was not found/],
    [{ ffmpeg: await writeFakeFfmpeg('kill -9 $$') }, /^FFmpeg did not finish/],
    [{ ffmpeg: await writeFakeFfmpeg('exec sleep 60') }, /^FFmpeg did not finish/],
    [{ ffprobe: join(scratch, 'none') }, /^ffprobe was not found/],
  ];
  const good = await recording(1, ['-c:a', 'libopus', '-f', 'webm']);
  for (const [change, expected] of cases) {
    const refused = await convertRecording('scn_01', good, 'matroska', newPath(), { ...tools, ...change }, { timeoutMs: 1_000 });
    assert.ok('problem' in refused);
    assert.match(refused.problem, expected);
  }
});

test('when FFmpeg itself fails, the recording is not blamed and nobody is told to record again', async () => {
  const noSpace = "echo 'Error writing trailer: No space left on device' >&2";
  const broken = await writeFakeFfmpeg('exit 127', 'echo "error while loading shared libraries" >&2; exit 127');
  const cases: [string, RegExp][] = [
    [broken, /^FFmpeg does not work on this computer/],
    [await writeFakeFfmpeg(`${noSpace}; exit 228`), /^The disk is full/],
    // It can also end as if all was well.
    [await writeFakeFfmpeg(`"$REAL" "$@"; ${noSpace}`), /^The disk is full/],
    [await writeFakeFfmpeg('echo "Decoder not found" >&2; exit 8'), /^FFmpeg could not convert the recording/],
  ];
  const good = await recording(1, ['-c:a', 'libopus', '-f', 'webm']);
  for (const [ffmpeg, expected] of cases) {
    const refused = await convert(good, 'matroska', { ffmpeg });
    assert.ok('problem' in refused, `${expected}`);
    assert.match(refused.problem, expected);
    assert.match(refused.problem, /nothing was saved.*recording itself may be fine/);
    assert.doesNotMatch(refused.problem, /Record the scene again/);
  }
});

test('a recording that breaks off is kept, and said to be damaged', async () => {
  const good = await readFile(await recording(4, ['-c:a', 'aac', '-f', 'adts']));
  // Bad bytes in the middle of the sound, in a container that still reads.
  const adts = newPath();
  await writeFile(adts, good);
  const whole = newPath();
  await runTestFfmpeg(['-f', 'aac', '-i', `file:${adts}`, '-c', 'copy', '-movflags', '+faststart', '-f', 'mp4', `file:${whole}`]);
  const bytes = await readFile(whole);
  bytes.fill(0xff, bytes.length - 12_000, bytes.length - 6_000);
  const broken = newPath();
  await writeFile(broken, bytes);
  const converted = await convert(broken, 'mov');
  assert.ok('durationMs' in converted, JSON.stringify(converted));
  assert.equal(converted.mayBeDamaged, true);
});
