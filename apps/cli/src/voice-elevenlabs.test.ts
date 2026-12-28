// The paid voice, against a fake fetch. Nothing here can reach a network, and the key is not real.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { toneWav } from '../../media-executor/src/testing/audio.ts';
import { FAKE_KEY, fakeElevenLabs, neverAnswers, speechReply, toneMp3 } from '../../media-executor/src/testing/fake-elevenlabs.ts';
import type { FakeElevenLabs, RecordedRequest } from '../../media-executor/src/testing/fake-elevenlabs.ts';
import { writeFakeFfprobe } from '../../media-executor/src/testing/fake-ffmpeg.ts';
import { writeMarkerJob } from '../../media-executor/src/testing/marker-job.ts';
import { assertFfmpegInstalled } from '../../media-executor/src/testing/markers.ts';
import { runCli } from './cli.ts';
import type { InterruptSignal } from './plan-command.ts';
import { runRenderCommand } from './render-command.ts';
import { runVoiceCommand } from './voice-command.ts';
import type { ShownPreview, VoiceEnvironment } from './voice-elevenlabs.ts';

await assertFfmpegInstalled();
const scratch = await mkdtemp(join(tmpdir(), 'briefrender-elevenlabs-test-'));
after(() => rm(scratch, { recursive: true, force: true }));
const markerJob = join(scratch, 'job');
await writeMarkerJob(markerJob);
const mp3 = await toneMp3(2);

const NARRATIONS = ['Revenue climbs steadily across the four quarters.', String.raw`- Costs: 100% {below} "revenue" \ fine.`];
const ALL_CHARACTERS = NARRATIONS.join('').length;

let copyCount = 0;
async function freshJob(): Promise<string> {
  copyCount += 1;
  const folder = join(scratch, `copy-${copyCount}`);
  await cp(markerJob, folder, { recursive: true });
  return folder;
}

const goodReply = (request: RecordedRequest): Response => new Response(JSON.stringify(speechReply(request.text, mp3, 2)));

interface CommandRun {
  exitCode: number;
  stdout: string;
  stderr: string;
}

async function voice(folder: string, service: FakeElevenLabs, flags: string[] = [], environment: Partial<VoiceEnvironment> = {}, ffprobe = 'ffprobe'): Promise<CommandRun> {
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const argv = [folder, '--driver', 'elevenlabs', '--voice', 'voice123', ...flags];
  const exitCode = await runVoiceCommand(argv, io, { tools: { ffprobe }, environment: { elevenLabsApiKey: FAKE_KEY, fetch: service.fetch, ...environment } });
  assert.ok(!(stdout + stderr).includes(FAKE_KEY));
  return { exitCode, stdout, stderr };
}

async function run(argv: string[]): Promise<CommandRun> {
  let stdout = '';
  let stderr = '';
  const exitCode = await runVoiceCommand(argv, { stdout: { write: (text) => (stdout += text) }, stderr: { write: (text) => (stderr += text) } });
  return { exitCode, stdout, stderr };
}

async function digestFor(folder: string, flags: string[] = []): Promise<string> {
  const silent = fakeElevenLabs(goodReply);
  const preview = await voice(folder, silent, flags);
  assert.equal(preview.exitCode, 0, preview.stderr);
  assert.equal(silent.requests.length, 0);
  return /--confirm-cost ([0-9a-f]{64})\n/.exec(preview.stdout)?.[1] ?? assert.fail(preview.stdout);
}

async function confirmed(folder: string, service: FakeElevenLabs, environment?: Partial<VoiceEnvironment>): Promise<CommandRun> {
  return voice(folder, service, ['--confirm-cost', await digestFor(folder)], environment);
}

const readJson = async (folder: string, name: string): Promise<any> => JSON.parse(await readFile(join(folder, name), 'utf8'));

async function editPlan(folder: string, change: (plan: any) => void): Promise<void> {
  const plan = await readJson(folder, 'plan.json');
  change(plan);
  await writeFile(join(folder, 'plan.json'), JSON.stringify(plan));
}

async function everyFileText(folder: string): Promise<string> {
  const names = await readdir(folder, { recursive: true, withFileTypes: true });
  const files = names.filter((name) => name.isFile()).map((name) => readFile(join(name.parentPath, name.name), 'latin1'));
  return (await Promise.all(files)).join('\n');
}

test('without a digest it shows what would be sent and its cost, and does nothing', async () => {
  const folder = await freshJob();
  const before = await readdir(folder, { recursive: true });
  const service = fakeElevenLabs(goodReply);
  const preview = await voice(folder, service);
  assert.equal(preview.exitCode, 0, preview.stderr);
  assert.equal(service.requests.length, 0);
  assert.deepStrictEqual(await readdir(folder, { recursive: true }), before);
  // 88 characters at $0.08 per 1,000 is $0.00704, rounded up.
  assert.equal(ALL_CHARACTERS, 88);
  const digest = await digestFor(folder);
  assert.equal(
    preview.stdout,
    'Voice preview for ElevenLabs: voice "voice123", model eleven_multilingual_v2. This preview sends nothing.\n' +
      'Would be sent, as the text of the narration:\n' +
      '  "scn_01"  49 characters\n' +
      '  "scn_02"  39 characters\n' +
      'Total: 2 request(s), 88 characters, at most $0.0071\n' +
      'Price: $0.08 per 1,000 characters (elevenlabs.io/pricing/api, before tax, read 2026-12-26).\n' +
      `To send exactly this, repeat the command with: --confirm-cost ${digest}\n`,
  );
});

test('a caller can be told of the preview, without the line for the command line', async () => {
  const folder = await freshJob();
  const service = fakeElevenLabs(goodReply);
  const shown: ShownPreview[] = [];
  const preview = await voice(folder, service, [], { onPreview: (one) => shown.push(one) });
  assert.equal(shown.length, 1);
  assert.equal(shown[0]?.preview.characters, ALL_CHARACTERS);
  assert.ok(preview.stdout.startsWith(`${shown[0]?.lines.join('\n')}\nTo send exactly this, repeat the command with: `));
  assert.equal(service.requests.length, 0);
});

test('a wrong or stale digest, or no usable key, sends nothing', async () => {
  const folder = await freshJob();
  const service = fakeElevenLabs(goodReply);
  const digest = await digestFor(folder);
  const flashDigest = await digestFor(folder, ['--model', 'eleven_flash_v2_5']);
  assert.notEqual(digest, flashDigest);
  for (const wrong of ['', 'x', flashDigest, digest.toUpperCase()]) {
    const refused = await voice(folder, service, ['--confirm-cost', wrong]);
    assert.equal(refused.exitCode, 1);
    assert.match(refused.stderr, /^The cost confirmation does not match what this run would send\. Nothing was sent\./);
    assert.ok(!refused.stderr.includes(digest));
  }
  await editPlan(folder, (plan) => (plan.scenes[1].narration.text += ' More.'));
  assert.match((await voice(folder, service, ['--confirm-cost', digest])).stderr, /does not match/);
  const fresh = await digestFor(folder);
  assert.match((await voice(folder, service, ['--confirm-cost', fresh], { elevenLabsApiKey: undefined })).stderr, /^ELEVENLABS_API_KEY is not set\. Nothing was sent\.\n$/);
  const badKey = await voice(folder, service, ['--confirm-cost', fresh], { elevenLabsApiKey: 'secret\nkey' });
  assert.ok(badKey.stderr.includes('characters that a key cannot have') && !badKey.stderr.includes('secret'));
  assert.equal(service.requests.length, 0);
});

test('a confirmed run saves the clips, the cost and voice.json; the next run costs nothing', async () => {
  const folder = await freshJob();
  const service = fakeElevenLabs(goodReply);
  const paid = await confirmed(folder, service);
  assert.equal(paid.exitCode, 0, paid.stderr);
  assert.deepStrictEqual(service.requests.map((request) => request.text), NARRATIONS);
  assert.match(paid.stdout, /^Voice \(elevenlabs\): 2 scenes with narration, 2 made, 0 unchanged, 4\.\d\d s of audio\n/);
  assert.ok(paid.stdout.includes('Cost at the listed price: $0.0071 (approved at most $0.0071)\nThe cost is recorded in voice-cost.json.\n'), paid.stdout);
  const track = await readJson(folder, 'voice.json');
  assert.match(track.scenes[0].file, /^voice\/elevenlabs\/scn_01-[0-9a-f]{12}\.mp3$/);
  assert.deepStrictEqual([track.scenes[0].driver, track.scenes[0].voice, track.scenes[0].model], ['elevenlabs', 'voice123', 'eleven_multilingual_v2']);
  const cost = await readJson(folder, 'voice-cost.json');
  assert.deepStrictEqual([cost.outcome, cost.cost_of_saved_clips_usd, cost.possible_further_cost_usd], ['ok', 0.00704, 0]);
  assert.deepStrictEqual(cost.requests.map((request: any) => request.outcome), ['saved', 'saved']);
  assert.equal((await readFile(join(folder, 'voice-cost-history.jsonl'), 'utf8')).trim().split('\n').length, 1);
  assert.ok(!(await everyFileText(folder)).includes(FAKE_KEY));

  // Also after another voice was tried, and voice.json no longer names the paid clips.
  assert.equal((await run([folder, '--driver', 'silence'])).exitCode, 0);
  const again = await voice(folder, service);
  assert.equal(again.exitCode, 0, again.stderr);
  assert.ok(again.stdout.startsWith('Every scene has its audio already, so nothing was sent and nothing was paid.\n'), again.stdout);
  assert.deepStrictEqual(await readJson(folder, 'voice.json'), track);
  assert.equal(service.requests.length, 2);
});

test('what the service says each request cost stands beside our own number, which stays the same', async () => {
  const folder = await freshJob();
  const service = fakeElevenLabs((request) => {
    const headers: Record<string, string> = request.text === NARRATIONS[0] ? { 'character-cost': '25' } : { 'character-cost': 'many' };
    return new Response(JSON.stringify(speechReply(request.text, mp3, 2)), { headers });
  });
  assert.equal((await confirmed(folder, service)).exitCode, 0);
  const cost = await readJson(folder, 'voice-cost.json');
  assert.equal(cost.cost_of_saved_clips_usd, 0.00704);
  assert.deepStrictEqual(cost.requests.map((request: any) => request.reported_character_cost), [25, null]);
});

test('of two confirmed runs at the same moment only one sends anything', async () => {
  const folder = await freshJob();
  const digest = await digestFor(folder);
  const service = fakeElevenLabs(goodReply);
  const both = await Promise.all([1, 2].map(() => voice(folder, service, ['--confirm-cost', digest])));
  assert.deepStrictEqual(both.map((one) => one.exitCode).sort(), [0, 1]);
  assert.match(both.find((one) => one.exitCode === 1)?.stderr ?? '', /^Another voice command \(process \d+\) is working in this folder\. Nothing was sent\./);
  assert.equal(service.requests.length, 2);
  assert.ok(!(await readdir(folder)).includes('voice.lock'));
});

test('changed words send only their own scene again', async () => {
  const folder = await freshJob();
  const service = fakeElevenLabs(goodReply);
  assert.equal((await confirmed(folder, service)).exitCode, 0);
  await editPlan(folder, (plan) => (plan.scenes[1].narration.text = 'Costs fall.'));
  assert.ok((await voice(folder, service)).stdout.includes('Already saved, so not sent again: 1 scene(s).\nWould be sent, as the text of the narration:\n  "scn_02"  11 characters\n'));
  assert.equal((await confirmed(folder, service)).exitCode, 0);
  assert.deepStrictEqual(service.requests.slice(2).map((request) => request.text), ['Costs fall.']);
});

test("a person's own recording is never sent for or replaced", async () => {
  const folder = await freshJob();
  await mkdir(join(folder, 'voice'));
  const recording = toneWav(440, 900);
  await writeFile(join(folder, 'voice/scn_01.wav'), recording);
  const service = fakeElevenLabs(goodReply);
  assert.ok((await voice(folder, service)).stdout.includes('Scene "scn_01" uses your own recording "voice/scn_01.wav"; it is not sent.\n'));
  assert.equal((await confirmed(folder, service)).exitCode, 0);
  assert.deepStrictEqual(service.requests.map((request) => request.text), [NARRATIONS[1]]);
  assert.deepStrictEqual(await readFile(join(folder, 'voice/scn_01.wav')), recording);
  const track = await readJson(folder, 'voice.json');
  assert.deepStrictEqual(track.scenes.map((scene: any) => scene.driver), ['files', 'elevenlabs']);

  // The files driver keeps the paid clip of the scene that has no recording.
  const files = await run([folder, '--driver', 'files']);
  assert.equal(files.exitCode, 0, files.stderr);
  assert.deepStrictEqual(await readJson(folder, 'voice.json'), track);

  // Its file has gone, but voice.json still says that a person spoke this scene.
  await rm(join(folder, 'voice/scn_01.wav'));
  const gone = await voice(folder, service);
  assert.equal(gone.exitCode, 1);
  assert.match(gone.stderr, /Scene "scn_01": voice\.json says that it uses your own recording "voice\/scn_01\.wav", which is not there;.*\nNothing was sent\.\n$/);
  // A recording that cannot be read is settled by its owner, not passed over.
  await writeFile(join(folder, 'voice/scn_01.ogg'), 'x');
  assert.match((await voice(folder, service)).stderr, /its recording "voice\/scn_01\.ogg" cannot be used/);
  assert.equal(service.requests.length, 1);
});

test('the first problem stops the run, the paid clip is kept, and only the rest is sent later', async () => {
  const answers: [name: string, answer: (request: RecordedRequest) => Response | Promise<Response>, outcome: string, message: RegExp][] = [
    ['server error', () => new Response('', { status: 500 }), 'uncertain', /HTTP 500\. It is not known whether this request was billed/],
    ['refused', () => new Response('', { status: 401 }), 'refused', /HTTP 401 .*\. A refused request is not normally billed\./],
    ['too many', () => new Response('', { status: 429 }), 'refused', /HTTP 429/],
    ['timeout', neverAnswers, 'uncertain', /no reply arrived within 0\.2 seconds\. It is not known/],
    ['not JSON', () => new Response('no'), 'uncertain', /not valid JSON/],
  ];
  for (const [name, answer, outcome, message] of answers) {
    const folder = await freshJob();
    const service = fakeElevenLabs((request, index) => (index === 1 ? answer(request) : goodReply(request)));
    const stopped = await confirmed(folder, service, { requestTimeoutMs: 200 });
    assert.equal(stopped.exitCode, 1, name);
    assert.match(stopped.stderr, /^Scene "scn_02": no audio was saved: /);
    assert.match(stopped.stderr, message);
    assert.equal(service.requests.length, 2, `${name}: no second try`);
    assert.ok(!(await readdir(folder)).includes('voice.json'));
    const cost = await readJson(folder, 'voice-cost.json');
    assert.deepStrictEqual([cost.outcome, cost.requests.map((request: any) => request.outcome)], ['failed', ['saved', outcome]]);
    assert.equal(cost.possible_further_cost_usd, outcome === 'uncertain' ? 0.00312 : 0);
    assert.equal(stopped.stdout.includes('Scene "scn_02" may have cost up to $0.0032 more; that is not known.'), outcome === 'uncertain');

    const rest = await confirmed(folder, service);
    assert.equal(rest.exitCode, 0, rest.stderr);
    assert.deepStrictEqual(service.requests.slice(2).map((request) => request.text), [NARRATIONS[1]]);
    assert.equal((await readFile(join(folder, 'voice-cost-history.jsonl'), 'utf8')).trim().split('\n').length, 2);
  }
});

test('an approval works once, also after a timeout; the next preview names what may have been billed', async () => {
  const folder = await freshJob();
  const digest = await digestFor(folder);
  const service = fakeElevenLabs((request, index) => (index === 0 ? neverAnswers(request) : goodReply(request)));
  assert.equal((await voice(folder, service, ['--confirm-cost', digest], { requestTimeoutMs: 50 })).exitCode, 1);
  const again = await voice(folder, service, ['--confirm-cost', digest]);
  assert.equal(again.exitCode, 1);
  assert.match(again.stderr, /^The cost confirmation does not match what this run would send\. Nothing was sent\. An approval works only once/);
  assert.equal(service.requests.length, 1);

  const preview = await voice(folder, service);
  const warning = 'Warning: scene "scn_01" was sent before without its audio being saved, so it may already have been billed. Sending it again could cost up to $0.0040 a second time.\n';
  assert.ok(preview.stdout.includes(`"scn_02"  39 characters\n${warning}Total: 2 request(s)`), preview.stdout);
  const paid = await confirmed(folder, service);
  assert.equal(paid.exitCode, 0, paid.stderr);
  assert.ok(paid.stdout.includes('Not counted here: earlier requests for "scn_01", which may have been billed too; see voice-cost-history.jsonl.\n'), paid.stdout);

  // Its audio is saved now, so a later change of its words is an ordinary request.
  await editPlan(folder, (plan) => (plan.scenes[0].narration.text = 'Other words.'));
  assert.ok(!(await voice(folder, service)).stdout.includes('Warning'));
});

test('a doubt about an earlier request outlives a later run that was refused', async () => {
  const folder = await freshJob();
  await confirmed(folder, fakeElevenLabs(() => new Response('', { status: 500 })));
  await confirmed(folder, fakeElevenLabs(() => new Response('', { status: 401 })));
  assert.match((await voice(folder, fakeElevenLabs(goodReply))).stdout, /Warning: scene "scn_01" was sent before/);
});

test('an approval is used up even when the paid clips are deleted', async () => {
  const folder = await freshJob();
  const digest = await digestFor(folder);
  const service = fakeElevenLabs(goodReply);
  assert.equal((await voice(folder, service, ['--confirm-cost', digest])).exitCode, 0);
  await rm(join(folder, 'voice'), { recursive: true });
  assert.equal((await voice(folder, service, ['--confirm-cost', digest])).exitCode, 1);
  // One of the two cost files is enough to know that it was used.
  await rm(join(folder, 'voice-cost.json'));
  assert.equal((await voice(folder, service, ['--confirm-cost', digest])).exitCode, 1);
  assert.equal(service.requests.length, 2);
});

test('an approval used by a run that was killed cannot be used again', { timeout: 60_000 }, async (t) => {
  const folder = await freshJob();
  const digest = await digestFor(folder);
  // A process of its own, whose fake fetch says "sent" and never answers.
  const child = spawn(process.execPath, ['--input-type=module', '--eval', `
    import { runVoiceCommand } from ${JSON.stringify(new URL('./voice-command.ts', import.meta.url).href)};
    const fetch = () => new Promise(() => process.stdout.write('sent'));
    const io = { stdout: process.stderr, stderr: process.stderr };
    await runVoiceCommand(${JSON.stringify([folder, '--driver', 'elevenlabs', '--voice', 'voice123', '--confirm-cost', digest])}, io, { environment: { elevenLabsApiKey: ${JSON.stringify(FAKE_KEY)}, fetch } });
  `], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill('SIGKILL'));
  await once(child.stdout, 'data');
  child.kill('SIGKILL');
  await once(child, 'exit');

  const service = fakeElevenLabs(goodReply);
  assert.match((await voice(folder, service, ['--confirm-cost', digest])).stderr, /^An earlier voice command \(process \d+, no longer running on this computer\)/);
  await rm(join(folder, 'voice.lock'));
  assert.match((await voice(folder, service, ['--confirm-cost', digest])).stderr, /An approval works only once/);
  assert.match((await voice(folder, service)).stdout, /Warning: scene "scn_01" was sent before/);
  assert.equal(service.requests.length, 0);
});

test('a cost record that cannot be read is never taken for an empty one', async () => {
  const service = fakeElevenLabs(goodReply);
  for (const [name, content] of [['voice-cost.json', '{"outcome":'], ['voice-cost-history.jsonl', '{}\n{"requests":[{"scene_id":5}]}\n']] as const) {
    const folder = await freshJob();
    const digest = await digestFor(folder);
    await writeFile(join(folder, name), content);
    assert.ok((await voice(folder, service)).stdout.includes(`Warning: part of ${name} cannot be read, so scenes that may already have been billed can be missing here. Check your ElevenLabs usage.\n`));
    assert.equal((await voice(folder, service, ['--confirm-cost', digest])).exitCode, 1);
    await rm(join(folder, name));
    await mkdir(join(folder, name));
    assert.ok((await voice(folder, service)).stderr.startsWith(`${name} is not a plain file of at most 20 MB, so what was sent before is not known. Nothing was sent.`));
  }
  assert.equal(service.requests.length, 0);
});

function interrupts() {
  let listener: ((signal: InterruptSignal) => void) | null = null;
  return {
    onInterrupt: (added: (signal: InterruptSignal) => void) => {
      listener = added;
      return () => (listener = null);
    },
    fire: (signal: InterruptSignal) => listener?.(signal),
    isListening: () => listener !== null,
  };
}

test('Ctrl-C keeps the clip that is on its way, and sends nothing more', async () => {
  const folder = await freshJob();
  const signals = interrupts();
  const service = fakeElevenLabs((request) => {
    signals.fire('SIGINT');
    signals.fire('SIGTERM');
    return goodReply(request);
  });
  const stopped = await confirmed(folder, service, { onInterrupt: signals.onInterrupt });
  assert.equal(stopped.exitCode, 130);
  assert.equal(service.requests.length, 1);
  assert.equal(signals.isListening(), false);
  const cost = await readJson(folder, 'voice-cost.json');
  assert.deepStrictEqual([cost.outcome, cost.requests.map((request: any) => request.outcome)], ['interrupted', ['saved']]);
  assert.ok((await voice(folder, service)).stdout.includes('Total: 1 request(s), 39 characters'));
});

test('Ctrl-C does not wait for ever for the last reply', async () => {
  const folder = await freshJob();
  const signals = interrupts();
  const service = fakeElevenLabs((request) => {
    signals.fire('SIGTERM');
    return neverAnswers(request);
  });
  const stopped = await confirmed(folder, service, { onInterrupt: signals.onInterrupt, lastReplyWaitMs: 30 });
  assert.equal(stopped.exitCode, 143);
  assert.match(stopped.stderr, /Scene "scn_01": no audio was saved: the run was interrupted before the reply arrived\. It is not known/);
  const cost = await readJson(folder, 'voice-cost.json');
  assert.deepStrictEqual([cost.outcome, cost.requests.map((request: any) => request.outcome)], ['interrupted', ['uncertain']]);
});

test('the cost record on disk names a request before its answer arrives', async () => {
  const folder = await freshJob();
  const seen: unknown[] = [];
  const service = fakeElevenLabs(async (request) => {
    const cost = await readJson(folder, 'voice-cost.json');
    seen.push([cost.outcome, cost.requests.map((sent: any) => sent.outcome)]);
    return goodReply(request);
  });
  assert.equal((await confirmed(folder, service)).exitCode, 0);
  assert.deepStrictEqual(seen, [['in_progress', ['waiting']], ['in_progress', ['saved', 'waiting']]]);
});

test('the record of a run that was killed goes into the history', async () => {
  const folder = await freshJob();
  await writeFile(join(folder, 'voice-cost.json'), JSON.stringify({ outcome: 'in_progress', requests: [{ scene_id: 'scn_01', outcome: 'waiting' }] }));
  assert.equal((await confirmed(folder, fakeElevenLabs(goodReply))).exitCode, 0);
  const lines = (await readFile(join(folder, 'voice-cost-history.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.deepStrictEqual(lines.map((line) => line.outcome), ['in_progress', 'ok']);
});

test('a doubt outlives a history line that could not be written and a later run that was refused', async () => {
  const folder = await freshJob();
  const history = join(folder, 'voice-cost-history.jsonl');
  const failing = fakeElevenLabs(async () => {
    await mkdir(history);
    return new Response('', { status: 500 });
  });
  assert.match((await confirmed(folder, failing)).stderr, /Cannot write to the job folder/);
  await rm(history, { recursive: true });
  await confirmed(folder, fakeElevenLabs(() => new Response('', { status: 401 })));
  assert.match((await voice(folder, fakeElevenLabs(goodReply))).stdout, /Warning: scene "scn_01" was sent before/);
  const outcomes = async () => (await readFile(history, 'utf8')).trim().split('\n').map((line) => JSON.parse(line).requests[0].outcome);
  assert.deepStrictEqual(await outcomes(), ['uncertain', 'refused']);
  // A run whose line was written is not added again.
  await confirmed(folder, fakeElevenLabs(() => new Response('', { status: 401 })));
  assert.deepStrictEqual(await outcomes(), ['uncertain', 'refused', 'refused']);
});

test('a paid clip that a person edited is kept like a recording, also beside scenes to send', async () => {
  const folder = await freshJob();
  const service = fakeElevenLabs(goodReply);
  assert.equal((await confirmed(folder, service)).exitCode, 0);
  const file = (await readJson(folder, 'voice.json')).scenes[1].file;
  const trimmed = await toneMp3(1);
  await writeFile(join(folder, file), trimmed);
  const keptLine = `Scene "scn_02" uses its paid audio "${file}", which was edited since it was saved; it is kept like a recording of your own and not sent.\n`;
  const free = await voice(folder, service);
  assert.equal(free.exitCode, 0, free.stderr);
  assert.ok(free.stdout.startsWith(`${keptLine}Every scene has its audio already`), free.stdout);
  assert.ok((await readJson(folder, 'voice.json')).scenes[1].duration_ms < 1100);

  await editPlan(folder, (plan) => (plan.scenes[0].narration.text = 'Other words.'));
  const preview = await voice(folder, service);
  assert.ok(preview.stdout.includes(`${keptLine}Would be sent, as the text of the narration:\n  "scn_01"  12 characters\nTotal: 1 `), preview.stdout);
  assert.equal((await confirmed(folder, service)).exitCode, 0);
  assert.equal((await run([folder, '--driver', 'files'])).exitCode, 0);
  assert.deepStrictEqual(await readFile(join(folder, file)), trimmed);
  assert.deepStrictEqual(service.requests.slice(2).map((request) => request.text), ['Other words.']);
  // The word times belong to the audio as it was paid for.
  assert.match((await render(folder)).stderr, /scene "scn_02": its captions are timed by word count, because the word times of its audio cannot be used \(they belong to another audio file\)/);
});

test('a paid clip that lost its record is still used', async () => {
  const folder = await freshJob();
  const service = fakeElevenLabs(goodReply);
  assert.equal((await confirmed(folder, service)).exitCode, 0);
  await rm(join(folder, (await readJson(folder, 'voice.json')).scenes[0].timing_file));
  assert.match((await voice(folder, service)).stdout, /^Every scene has its audio already/);
});

test('paid audio that cannot be used says that it was paid for and what can be done', async () => {
  const tooLong = await toneMp3(125);
  const cases: [audio: Buffer, reason: string][] = [
    [Buffer.from('ID3 junk'), 'it cannot be read as sound'],
    [tooLong, 'it is longer than the 120 seconds one scene may have'],
  ];
  for (const [audio, reason] of cases) {
    const folder = await freshJob();
    const service = fakeElevenLabs((request) => new Response(JSON.stringify(speechReply(request.text, audio, 2))));
    const paid = await confirmed(folder, service);
    assert.equal(paid.exitCode, 1);
    assert.equal(service.requests.length, 1);
    const [file] = (await readdir(join(folder, 'voice/elevenlabs'))).filter((name) => name.endsWith('.mp3'));
    const message = `Scene "scn_01": its ElevenLabs audio "voice/elevenlabs/${file}" was paid for but cannot be used, because ${reason}. Record the scene yourself as voice/scn_01.wav, or change its narration, or delete that file; the last two mean paying for the scene again.`;
    assert.ok(paid.stderr.startsWith(`${message}\n`), paid.stderr);
    // Later runs, the preview included, say the same and send nothing.
    const later = await voice(folder, service);
    assert.equal(later.exitCode, 1);
    assert.ok(later.stderr.includes(message), later.stderr);
    assert.equal(service.requests.length, 1);
  }
});

test('nothing is previewed or sent while ffprobe does not work', async () => {
  const folder = await freshJob();
  const digest = await digestFor(folder);
  const service = fakeElevenLabs(goodReply);
  for (const version of ['echo "error while loading shared libraries" >&2; exit 127', 'exit 0']) {
    const broken = await writeFakeFfprobe('exit 127', version);
    for (const flags of [[], ['--confirm-cost', digest]]) {
      const refused = await voice(folder, service, flags, {}, broken);
      assert.equal(refused.exitCode, 1);
      assert.match(refused.stderr, /ffprobe does not work here \(.*\), so audio cannot be measured; .*\nNothing was sent\.\n$/);
      assert.equal(refused.stdout, '');
    }
  }
  assert.equal(service.requests.length, 0);
});

test('a paid clip that ffprobe could not measure this time is kept, not called unusable, and not sent again', async () => {
  // Stopped by Ctrl-C while it measured, or broken since the run began.
  const later: [body: string, message: RegExp][] = [
    ['kill -INT $$', /^Scene "scn_01": the length of its audio file "voice\/elevenlabs\/scn_01-\w+\.mp3" could not be measured this time \(ffprobe: it was stopped by SIGINT\)\. Run the command again\. This audio was paid for and is kept; the scene is not sent again\.\n/],
    ['exit 127', /^ffprobe does not work here \(it stopped with exit code 127\)/],
  ];
  for (const [body, message] of later) {
    const folder = await freshJob();
    // $0 is the program's own path: once the marker lies beside it, it stops working.
    const ffprobe = await writeFakeFfprobe(body, body === 'exit 127' ? 'if [ -e "$0.broken" ]; then exit 127; fi; exec "$REAL" "$@"' : undefined);
    const service = fakeElevenLabs(async (request) => {
      await writeFile(`${ffprobe}.broken`, '');
      return goodReply(request);
    });
    const stopped = await voice(folder, service, ['--confirm-cost', await digestFor(folder)], {}, ffprobe);
    assert.equal(stopped.exitCode, 1);
    assert.match(stopped.stderr, message);
    assert.doesNotMatch(stopped.stderr, /cannot be used|delete/);
    assert.equal(service.requests.length, 1);

    const rest = await confirmed(folder, service);
    assert.equal(rest.exitCode, 0, rest.stderr);
    assert.deepStrictEqual(service.requests.map((request) => request.text), NARRATIONS);
  }
});

test('paid audio whose folder vanished or cannot be written is still saved, and used by the next run', async () => {
  // The folder was deleted while the reply was on its way: it is made again and the run goes on.
  const deleted = await freshJob();
  const deleting = fakeElevenLabs(async (request, index) => {
    if (index === 0) await rm(join(deleted, 'voice'), { recursive: true });
    return goodReply(request);
  });
  const paid = await confirmed(deleted, deleting);
  assert.equal(paid.exitCode, 0, paid.stderr);

  // A file is in the folder's place: the job folder itself takes the audio, and the run stops.
  const blocked = await freshJob();
  const blocking = fakeElevenLabs(async (request) => {
    await rm(join(blocked, 'voice'), { recursive: true });
    await writeFile(join(blocked, 'voice'), 'in the way');
    return goodReply(request);
  });
  const stopped = await confirmed(blocked, blocking);
  assert.equal(stopped.exitCode, 1);
  assert.equal(blocking.requests.length, 1);
  const [file] = (await readdir(blocked)).filter((name) => name.endsWith('.mp3'));
  assert.match(file ?? '', /^paid-voice-scn_01-[0-9a-f]{12}\.mp3$/);
  assert.deepStrictEqual(await readFile(join(blocked, file ?? '')), mp3);
  assert.ok(stopped.stderr.startsWith(`Scene "scn_01": its paid audio is safe in "${file}", because voice/elevenlabs/ could not be written (`), stopped.stderr);
  assert.match(stopped.stderr, /\)\. Nothing more was sent\. Free some space or repair that folder, then run the command again; this scene is not sent again\.\n/);
  const cost = await readJson(blocked, 'voice-cost.json');
  assert.deepStrictEqual(cost.requests.map((request: any) => request.outcome), ['saved']);
  assert.equal(cost.possible_further_cost_usd, 0);

  await rm(join(blocked, 'voice'));
  const rest = fakeElevenLabs(goodReply);
  assert.equal((await confirmed(blocked, rest)).exitCode, 0);
  assert.deepStrictEqual(rest.requests.map((request) => request.text), [NARRATIONS[1]]);
  const track = await readJson(blocked, 'voice.json');
  assert.deepStrictEqual([track.scenes[0].file, track.scenes[0].timing_file], [file, file?.replace('.mp3', '.json')]);
  assert.doesNotMatch((await render(blocked)).stderr, /Note:/);
});

test('where the paid audio is gets said even when the cost record cannot be written any more', async () => {
  const folder = await freshJob();
  const service = fakeElevenLabs(async (request) => {
    await rm(join(folder, 'voice'), { recursive: true });
    await writeFile(join(folder, 'voice'), 'in the way');
    await rm(join(folder, 'voice-cost.json'));
    await mkdir(join(folder, 'voice-cost.json'));
    return goodReply(request);
  });
  const stopped = await confirmed(folder, service);
  assert.equal(stopped.exitCode, 1);
  assert.match(stopped.stderr, /^Scene "scn_01": its paid audio is safe in "paid-voice-scn_01-\w+\.mp3".*\nCannot write to the job folder \(\w+\), so the run was stopped\./);
});

test('paid audio that fits nowhere is reported as lost', async () => {
  // The name of the second place is known from a run beside this one.
  const probe = await freshJob();
  assert.equal((await confirmed(probe, fakeElevenLabs(goodReply))).exitCode, 0);
  const secondPlace = `paid-voice-${(await readJson(probe, 'voice.json')).scenes[0].file.split('/')[2]}`;
  const folder = await freshJob();
  const service = fakeElevenLabs(async (request) => {
    await rm(join(folder, 'voice'), { recursive: true });
    await writeFile(join(folder, 'voice'), 'in the way');
    // A file cannot be renamed over a folder.
    await mkdir(join(folder, secondPlace));
    return goodReply(request);
  });
  const lost = await confirmed(folder, service);
  assert.equal(lost.exitCode, 1);
  assert.match(lost.stderr, /^Scene "scn_01": no audio was saved: the audio arrived but could be written neither in voice\/elevenlabs\/ \(\w+\) nor in the job folder \(\w+\)\. It is not known whether this request was billed/);
  assert.equal((await readJson(folder, 'voice-cost.json')).requests[0].outcome, 'uncertain');
});

test('audio whose record could not be written counts as saved', async () => {
  const probe = await freshJob();
  assert.equal((await confirmed(probe, fakeElevenLabs(goodReply))).exitCode, 0);
  const recordFile = (await readJson(probe, 'voice.json')).scenes[0].timing_file;
  const folder = await freshJob();
  const service = fakeElevenLabs(async (request, index) => {
    if (index === 0) await mkdir(join(folder, recordFile));
    return goodReply(request);
  });
  const stopped = await confirmed(folder, service);
  assert.equal(stopped.exitCode, 1);
  assert.equal(service.requests.length, 1);
  assert.match(stopped.stderr, /^Scene "scn_01": its paid audio is saved in "voice\/elevenlabs\/scn_01-\w+\.mp3", but the times of its words could not be \(\w+\), so its captions will follow the word count\. Nothing more was sent\./);
  assert.ok((await voice(folder, service)).stdout.includes('Already saved, so not sent again: 1 scene(s).'));
});

test('what would be paid for and lost is refused before anything is sent', async () => {
  const service = fakeElevenLabs(goodReply);
  const long = await freshJob();
  await editPlan(long, (plan) => (plan.scenes[0].narration.text = 'word '.repeat(400)));
  assert.match((await voice(long, service)).stderr, /its narration has 1999 characters; more than 1800 would last longer/);

  const linked = await freshJob();
  const digest = await digestFor(linked);
  const outside = await mkdtemp(join(scratch, 'outside-'));
  await symlink(outside, join(linked, 'voice'));
  assert.match((await voice(linked, service, ['--confirm-cost', digest])).stderr, /The voice folder leads outside the job folder.*Nothing was sent\.\n$/);
  await rm(join(linked, 'voice'));
  await symlink(join(outside, 'history'), join(linked, 'voice-cost-history.jsonl'));
  assert.match((await voice(linked, service, ['--confirm-cost', digest])).stderr, /^voice-cost-history\.jsonl is not a plain file/);
  assert.deepStrictEqual(await readdir(outside), []);
  assert.match((await voice(linked, service, ['--model', 'constructor'])).stderr, /^No price is known for the ElevenLabs model "constructor"/);
  assert.equal(service.requests.length, 0);
});

async function render(folder: string): Promise<{ stderr: string; cues: any[] }> {
  let stderr = '';
  const exitCode = await runRenderCommand([folder, '--size', '720p'], { stdout: { write: () => true }, stderr: { write: (text) => (stderr += text) } });
  assert.equal(exitCode, 0, stderr);
  return { stderr, cues: (await readJson(folder, 'manifest.json')).captions.cues };
}

test('captions follow the spoken words; times that do not fit are left out with a note', async () => {
  const folder = await freshJob();
  await editPlan(folder, (plan) => (plan.scenes[0].narration.text = 'Revenue climbs in every quarter we have. Two three.'));
  // The first sentence is over at 0.4 s, and "Two" comes after a long pause, at 1.7 s.
  const service = fakeElevenLabs((request) => {
    const reply = speechReply(request.text, mp3, 2);
    if (request.text.startsWith('Revenue')) {
      reply.alignment.character_start_times_seconds = reply.alignment.characters.map((_, index) => (index < 41 ? index / 100 : 1.7 + (index - 41) / 100));
      reply.alignment.character_end_times_seconds = reply.alignment.character_start_times_seconds.map((start) => start + 0.01);
    } else {
      reply.alignment.characters[0] = 'x';
    }
    return new Response(JSON.stringify(reply));
  });
  assert.equal((await confirmed(folder, service)).exitCode, 0);
  const byWord = await render(folder);
  // Shown for 30 frames after frame 12, then nothing until "Two" at frame 51. By word count the
  // change would be at frame 53 with no gap.
  assert.deepStrictEqual(byWord.cues.slice(0, 2).map((cue) => [cue.start_frame, cue.end_frame]), [[0, 42], [51, 68]]);
  assert.equal(byWord.stderr, 'Note: scene "scn_02": its captions are timed by word count, because the word times of its audio cannot be used (its characters are not the text that was sent).\n');

  // The times are bound to the audio: a record that names another file is not used.
  const track = await readJson(folder, 'voice.json');
  const record = await readJson(folder, track.scenes[0].timing_file);
  await writeFile(join(folder, track.scenes[0].timing_file), JSON.stringify({ ...record, audio_sha256: 'a'.repeat(64) }));
  assert.ok((await render(folder)).stderr.includes('scene "scn_01": its captions are timed by word count, because the word times of its audio cannot be used (they belong to another audio file)'));
});

test('the command line gives the voice command its key, and usage is checked', async () => {
  const folder = await freshJob();
  let stderr = '';
  const io = { stdout: { write: () => true }, stderr: { write: (text: string) => (stderr += text) } };
  const service = fakeElevenLabs(goodReply);
  const base = ['voice', folder, '--driver', 'elevenlabs', '--voice', 'voice123'];
  const digest = await digestFor(folder);
  assert.equal(await runCli([...base, '--confirm-cost', digest], io, { env: { ANTHROPIC_API_KEY: 'other' }, fetch: service.fetch }), 1);
  assert.match(stderr, /^ELEVENLABS_API_KEY is not set/);
  assert.equal(await runCli([...base, '--confirm-cost', digest], io, { env: { ELEVENLABS_API_KEY: FAKE_KEY }, fetch: service.fetch }), 0);
  assert.equal(service.requests.length, 2);
  for (const bad of [['elevenlabs'], ['elevenlabs', '--voice', '../x'], ['say', '--model', 'x'], ['files', '--confirm-cost', digest]]) {
    assert.equal((await run([folder, '--driver', ...bad])).exitCode, 2, bad.join(' '));
  }
});
