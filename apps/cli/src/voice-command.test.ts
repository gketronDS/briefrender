// The voice command in-process, and render with the voice.json it writes. Needs FFmpeg.
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { parseRenderManifest } from '../../../packages/contracts/src/render-manifest.ts';
import type { RenderManifest } from '../../../packages/contracts/src/render-manifest.ts';
import { probeAudio, DEFAULT_FFMPEG_TOOLS } from '../../media-executor/src/ffmpeg-tools.ts';
import { loudnessByFrame, toneWav } from '../../media-executor/src/testing/audio.ts';
import { writeFakeSay } from '../../media-executor/src/testing/fake-say.ts';
import { writeMarkerJob } from '../../media-executor/src/testing/marker-job.ts';
import { frameAt } from '../../../packages/render/src/frame-at.ts';
import { assertFfmpegInstalled, decodeGrayFrames, markerEdgeError } from '../../media-executor/src/testing/markers.ts';
import type { CliIo } from './cli.ts';
import { RENDER_USAGE_LINE, runRenderCommand } from './render-command.ts';
import { runVoiceCommand, VOICE_USAGE_LINE } from './voice-command.ts';
import type { VoiceTools } from './voice-command.ts';

await assertFfmpegInstalled();

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-voice-command-test-'));
after(() => rm(scratch, { recursive: true, force: true }));
const markerJob = join(scratch, 'job');
await writeMarkerJob(markerJob);

let copyCount = 0;
async function freshJob(): Promise<string> {
  copyCount += 1;
  const folder = join(scratch, `copy-${copyCount}`);
  await cp(markerJob, folder, { recursive: true });
  return folder;
}

interface CommandRun {
  exitCode: number;
  stdout: string;
  stderr: string;
}

async function run(command: (io: CliIo) => Promise<number>): Promise<CommandRun> {
  let stdout = '';
  let stderr = '';
  const exitCode = await command({ stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } });
  return { exitCode, stdout, stderr };
}

const voice = (argv: string[], tools?: VoiceTools): Promise<CommandRun> => run((io) => runVoiceCommand(argv, io, { tools }));
const render = (folder: string, ...flags: string[]): Promise<CommandRun> => run((io) => runRenderCommand([folder, '--size', '720p', ...flags], io));

async function readManifest(folder: string): Promise<RenderManifest> {
  return parseRenderManifest(JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8')));
}

async function editJson(path: string, change: (value: any) => void): Promise<void> {
  const value = JSON.parse(await readFile(path, 'utf8'));
  change(value);
  await writeFile(path, JSON.stringify(value));
}

// The marker plan with odd planned lengths, and a narration in all three scenes.
async function oddLengths(folder: string): Promise<void> {
  await editJson(join(folder, 'plan.json'), (plan) => {
    plan.scenes[0].duration = 1.777;
    plan.scenes[1].duration = 2.041;
    plan.scenes[2].duration = 1.013;
    plan.scenes[2].narration.text = 'The end.';
  });
}

test('silence end to end: voice, then a video with an AAC track timed from the clips', async () => {
  const folder = await freshJob();
  await oddLengths(folder);
  const spoken = await voice([folder, '--driver', 'silence']);
  assert.equal(spoken.exitCode, 0, spoken.stderr);
  assert.equal(spoken.stdout, `Voice (silence): 3 scenes with narration, 3 made, 0 unchanged, 4.83 s of audio\nWrote ${join(folder, 'voice.json')}\n`);
  const rendered = await render(folder, '--no-burned-captions');
  assert.equal(rendered.exitCode, 0, rendered.stderr);
  assert.ok(rendered.stdout.includes('Voice: 3 scenes have audio\n'), rendered.stdout);
  const manifest = await readManifest(folder);
  // ceil(1777 * 30 / 1000) + 6, and so on.
  assert.deepStrictEqual(manifest.scenes.map((scene) => scene.frame_count), [54 + 6, 62 + 6, 31 + 6]);
  assert.deepStrictEqual(manifest.scenes.map((scene) => scene.timing_source), ['measured_audio', 'measured_audio', 'measured_audio']);
  const audio = await probeAudio(join(folder, 'video.mp4'), DEFAULT_FFMPEG_TOOLS, 60_000);
  assert.ok(audio.status === 'probed' && audio.probe.codec === 'aac');
  assert.ok(Math.abs(audio.probe.durationSeconds - manifest.total_frames / 30) <= 1 / 30);
  // The last frame before each scene and its first frame show what the manifest says: scene 2
  // ends zoomed in and scene 3 starts on the whole slide, so one frame off would be seen.
  const frames = await decodeGrayFrames(join(folder, 'video.mp4'), 1280, 720, 1);
  assert.equal(frames.size, manifest.total_frames);
  for (const scene of manifest.scenes) {
    for (const frameNumber of [scene.first_frame - 1, scene.first_frame, scene.first_frame + 1].filter((frame) => frame >= 0)) {
      const view = frameAt(manifest, frameNumber);
      const measured = markerEdgeError(frames.get(frameNumber) as Uint8Array, 1280, 720, view, { width: view.picture!.width_px, height: view.picture!.height_px });
      assert.ok(measured.markersMeasured >= 1 && measured.maxErrorPx <= 2, `frame ${frameNumber}: ${JSON.stringify(measured)}`);
    }
  }
  const report = JSON.parse(await readFile(join(folder, 'render-report.json'), 'utf8'));
  assert.deepStrictEqual(report.audio, { codec: 'aac', sample_rate_hz: 48_000, channels: 1, bitrate_kbps: 192, clip_count: 3, maybe_damaged_scenes: [] });
  const again = await voice([folder, '--driver', 'silence']);
  assert.ok(again.stdout.startsWith('Voice (silence): 3 scenes with narration, 0 made, 3 unchanged, '), again.stdout);
});

test('a supplied recording is heard, and a scene with no narration keeps its planned length', async () => {
  const folder = await freshJob();
  await mkdir(join(folder, 'voice'));
  await writeFile(join(folder, 'voice/scn_01.wav'), toneWav(440, 1000));
  await writeFile(join(folder, 'voice/scn_02.wav'), toneWav(0, 1000));
  assert.equal((await voice([folder, '--driver', 'files'])).exitCode, 0);
  const rendered = await render(folder);
  assert.equal(rendered.exitCode, 0, rendered.stderr);
  const manifest = await readManifest(folder);
  assert.deepStrictEqual(manifest.scenes.map((scene) => [scene.frame_count, scene.timing_source]), [[36, 'measured_audio'], [36, 'measured_audio'], [30, 'plan_estimate']]);
  const loudness = await loudnessByFrame(join(folder, 'video.mp4'));
  assert.ok(Math.min(...loudness.slice(0, 29)) > 0.1);
  assert.ok(Math.max(...loudness.slice(33)) < 0.001);
});

test('voice and render refuse the same plan when its camera times cannot be fitted to the audio', async () => {
  const badTimes: ((scene: any) => void)[] = [
    (scene) => (scene.duration = 1e-310),
    (scene) => Object.assign(scene, { duration: 0.1, focus_order: [{ kind: 'pan', start: -1.7e308, duration: 1.7e308 }] }),
  ];
  for (const change of badTimes) {
    const folder = await freshJob();
    await mkdir(join(folder, 'voice'));
    await writeFile(join(folder, 'voice/scn_01.wav'), toneWav(440, 4000));
    await writeFile(join(folder, 'voice/scn_02.wav'), toneWav(440, 1000));
    assert.equal((await voice([folder, '--driver', 'files'])).exitCode, 0);
    // The narration is the same, so voice.json still matches the plan.
    await editJson(join(folder, 'plan.json'), (plan) => change(plan.scenes[0]));
    const sentence = '  Scene "scn_01" has a planned length or camera times that cannot be fitted to its audio; run the plan step again.\n';
    const rendered = await render(folder);
    assert.deepStrictEqual([rendered.exitCode, rendered.stderr], [1, `Cannot render: 1 problem(s) found. Nothing was written.\n${sentence}`]);
    // Both when the entry could be kept and when it must be made.
    for (const voiceFile of ['kept', 'removed']) {
      if (voiceFile === 'removed') await rm(join(folder, 'voice.json'));
      const spoken = await voice([folder, '--driver', 'files']);
      assert.deepStrictEqual([spoken.exitCode, spoken.stderr], [1, `Cannot make the voice track: 1 problem(s) found. voice.json was not written.\n${sentence}`], voiceFile);
    }
  }
});

test('a recording that may be damaged is used with a warning, and the report names its scene', async () => {
  const folder = await freshJob();
  await mkdir(join(folder, 'voice'));
  const whole = toneWav(440, 2000);
  await writeFile(join(folder, 'voice/scn_01.wav'), whole.subarray(0, whole.length / 2));
  await writeFile(join(folder, 'voice/scn_02.wav'), toneWav(440, 1000));
  const warning =
    'Warning: scene "scn_01": its audio file "voice/scn_01.wav" may be damaged (its stated length does not match its sound, or part of it cannot be decoded); ' +
    'listen to it, as some narration may be missing.\n';
  // The second run keeps the clip, and still warns.
  for (const attempt of ['made', 'kept']) {
    const spoken = await voice([folder, '--driver', 'files']);
    assert.deepStrictEqual([spoken.exitCode, spoken.stderr], [0, warning], attempt);
  }
  const rendered = await render(folder);
  assert.deepStrictEqual([rendered.exitCode, rendered.stderr], [0, warning]);
  const report = JSON.parse(await readFile(join(folder, 'render-report.json'), 'utf8'));
  assert.deepStrictEqual(report.audio.maybe_damaged_scenes, ['scn_01']);
});

test('--no-voice ignores voice.json, even an unusable one', async () => {
  const folder = await freshJob();
  await writeFile(join(folder, 'voice.json'), 'NaN');
  const refused = await render(folder);
  assert.equal(refused.exitCode, 1);
  assert.equal(
    refused.stderr,
    'Cannot render: 1 problem(s) found. Nothing was written.\n  voice.json is not a voice file (not valid JSON); run the voice command again, or render with --no-voice.\n',
  );
  const silent = await render(folder, '--no-voice');
  assert.equal(silent.exitCode, 0, silent.stderr);
  const manifest = await readManifest(folder);
  assert.equal(manifest.total_frames, 240);
  assert.ok(!('audio_track' in manifest) && !silent.stdout.includes('Voice:'));
  const audio = await probeAudio(join(folder, 'video.mp4'), DEFAULT_FFMPEG_TOOLS, 60_000);
  assert.ok(audio.status === 'failed' && audio.message === 'the file has no audio stream');
});

test('render refuses a stale or hostile voice.json and writes nothing', async () => {
  const folder = await freshJob();
  assert.equal((await voice([folder, '--driver', 'silence'])).exitCode, 0);
  const good = await readFile(join(folder, 'voice.json'), 'utf8');
  await writeFile(join(scratch, 'outside.wav'), toneWav(440, 100));
  await symlink(join(scratch, 'outside.wav'), join(folder, 'voice/link.wav'));
  const before = (await readdir(folder)).sort();
  const cases: [change: (entry: Record<string, unknown>) => void, expected: string][] = [
    [(entry) => (entry.narration_sha256 = 'a'.repeat(64)), 'its narration has changed since its audio was made'],
    [(entry) => (entry.file = '../outside.wav'), 'is not a path inside the job folder'],
    [(entry) => (entry.file = 'voice/link.wav'), 'leads outside the job folder'],
    [(entry) => (entry.sha256 = 'a'.repeat(64)), 'is not the one voice.json records'],
    [(entry) => (entry.duration_ms = 86_400_000), 'lasts 86400 seconds; one scene\'s audio can last at most 120 seconds'],
  ];
  for (const [change, expected] of cases) {
    await writeFile(join(folder, 'voice.json'), good);
    await editJson(join(folder, 'voice.json'), (file) => change(file.scenes[0]));
    const refused = await render(folder);
    assert.equal(refused.exitCode, 1, expected);
    assert.ok(refused.stderr.startsWith('Cannot render: 1 problem(s) found. Nothing was written.\n') && refused.stderr.includes(expected), refused.stderr);
    assert.deepStrictEqual((await readdir(folder)).sort(), before);
  }
  // A plan edited after the voice step is the everyday case.
  await writeFile(join(folder, 'voice.json'), good);
  await editJson(join(folder, 'plan.json'), (plan) => (plan.scenes[0].narration.text = 'Edited.'));
  assert.ok((await render(folder)).stderr.includes('Scene "scn_01": its narration has changed'));
});

test('render never leaves a narrated scene silent by accident', async () => {
  const folder = await freshJob();
  assert.equal((await voice([folder, '--driver', 'silence'])).exitCode, 0);
  await editJson(join(folder, 'voice.json'), (file) => file.scenes.pop());
  const refused = await render(folder);
  assert.equal(refused.exitCode, 1);
  assert.equal(
    refused.stderr,
    'Cannot render: 1 problem(s) found. Nothing was written.\n  Scene "scn_02": it has narration but no audio; run the voice command again, or render with --no-voice.\n',
  );
  assert.ok(!(await readdir(folder)).includes('video.mp4'));
});

test('say uses --voice, or else the voice the plan names', async () => {
  const folder = await freshJob();
  const fake = await writeFakeSay(join(scratch, 'fake-say'));
  await editJson(join(folder, 'plan.json'), (plan) => (plan.voice_id = 'Samantha'));
  assert.equal((await voice([folder, '--driver', 'say'], { say: fake.program })).exitCode, 0);
  assert.equal((await voice([folder, '--driver', 'say', '--voice', 'Alex'], { say: fake.program })).exitCode, 0);
  const voicesUsed = (await fake.recordedRuns()).map((args) => args[1]);
  assert.deepStrictEqual(voicesUsed, ['Samantha', 'Samantha', 'Alex', 'Alex']);
});

test('a refused voice run prints one line per problem and writes no voice.json', async () => {
  const folder = await freshJob();
  const noFiles = await voice([folder, '--driver', 'files']);
  assert.equal(noFiles.exitCode, 1);
  assert.equal(
    noFiles.stderr,
    'Cannot make the voice track: 2 problem(s) found. voice.json was not written.\n' +
      '  Scene "scn_01": no audio was supplied; put it in the job folder as voice/scn_01.wav, .m4a, .mp3 or .aiff.\n' +
      '  Scene "scn_02": no audio was supplied; put it in the job folder as voice/scn_02.wav, .m4a, .mp3 or .aiff.\n',
  );
  const badName = await voice([folder, '--driver', 'say', '--voice', 'a;b']);
  assert.equal(badName.exitCode, 1);
  assert.ok(badName.stderr.includes('The voice name "a;b" cannot be used'), badName.stderr);
  assert.ok(!(await readdir(folder)).includes('voice.json'));
  const noPlan = await voice([scratch, '--driver', 'silence']);
  assert.equal(noPlan.stderr, `Cannot read plan: ${join(scratch, 'plan.json')} (ENOENT)\n`);
  // A file where the voice folder should go.
  await writeFile(join(folder, 'voice'), '');
  const inTheWay = await voice([folder, '--driver', 'silence']);
  assert.equal(inTheWay.exitCode, 1);
  assert.match(inTheWay.stderr, /^Cannot write output: .+ \(E[A-Z]+\)\n$/);
});

test('usage errors exit 2', async () => {
  const badUses = [[], [markerJob], [' ', '--driver', 'say'], [markerJob, '--driver', 'openai'], [markerJob, '--driver', 'constructor'], [markerJob, '--driver', 'silence', '--voice', 'Alex'], [markerJob, '--driver', 'say', '--x']];
  for (const argv of badUses) {
    const bad = await voice(argv);
    assert.deepStrictEqual([bad.exitCode, bad.stderr], [2, `${VOICE_USAGE_LINE}\n`], JSON.stringify(argv));
  }
  assert.ok(RENDER_USAGE_LINE.endsWith(' [--no-voice]'));
});
