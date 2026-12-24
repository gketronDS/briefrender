// The voice command in-process, and render with the voice.json it writes. Needs FFmpeg.
import assert from 'node:assert/strict';
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { writeFakeSay } from '../../media-executor/src/testing/fake-say.ts';
import { writeMarkerJob } from '../../media-executor/src/testing/marker-job.ts';
import { assertFfmpegInstalled } from '../../media-executor/src/testing/markers.ts';
import type { CliIo } from './cli.ts';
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

async function editJson(path: string, change: (value: any) => void): Promise<void> {
  const value = JSON.parse(await readFile(path, 'utf8'));
  change(value);
  await writeFile(path, JSON.stringify(value));
}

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
});
