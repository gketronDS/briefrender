// The page's download: a real FFmpeg makes a short 720p video; a stand-in FFmpeg that waits is
// used where a test needs a run that is still going.
import assert from 'node:assert/strict';
import { cp, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import type { TestContext } from 'node:test';
import { runCli } from '../cli/src/cli.ts';
import { DEFAULT_FFMPEG_TOOLS, probeAudio, probeVideo } from '../media-executor/src/ffmpeg-tools.ts';
import { runTestFfmpeg } from '../media-executor/src/testing/audio.ts';
import { writeNumberedCamera } from '../media-executor/src/testing/camera-file.ts';
import { writeFakeFfmpeg } from '../media-executor/src/testing/fake-ffmpeg.ts';
import { writeMarkerJob } from '../media-executor/src/testing/marker-job.ts';
import { writeDockerWithoutContainer } from '../media-executor/src/testing/stand-in-docker.ts';
import type { DownloadReply, DownloadView, VideoRunView } from './script-types.ts';
import { openEditor, saveBody } from './testing/editor-client.ts';
import type { EditorClient, EditorOptions } from './testing/editor-client.ts';
import { installAdvice } from './video-export.ts';
import { attachmentHeader } from './video-file.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-script-download-'));
after(() => rm(scratch, { recursive: true, force: true }));
const markerJob = join(scratch, 'marker');
await writeMarkerJob(markerJob);
// As a browser records it.
const recordingPath = join(scratch, 'recording.webm');
await runTestFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'libopus', '-live', '1', `file:${recordingPath}`]);
const recording = await readFile(recordingPath);
const silentIo = { stdout: { write: () => true }, stderr: { write: () => true } };

let copyCount = 0;
async function copyOf(job: string): Promise<string> {
  copyCount += 1;
  const folder = join(scratch, `copy-${copyCount}`);
  await cp(job, folder, { recursive: true });
  return folder;
}

const open = (t: TestContext, folder: string, video: EditorOptions['video'] = {}) => openEditor(t, folder, { video: { size: '720p', ...video } });

async function download(editor: EditorClient): Promise<DownloadView> {
  const reply = JSON.parse((await editor.send('GET', '/api/download')).text) as DownloadReply;
  assert.ok(reply.ok, JSON.stringify(reply));
  return reply.download;
}

async function prepare(editor: EditorClient, withoutSound = false) {
  return editor.change('/api/download/prepare', { base_fingerprint: (await editor.view()).fingerprint, without_sound: withoutSound });
}

async function latestRun(editor: EditorClient): Promise<VideoRunView> {
  return JSON.parse((await editor.send('GET', '/api/download/run')).text) as VideoRunView;
}

async function finishedRun(editor: EditorClient): Promise<Extract<VideoRunView, { state: 'finished' }>> {
  while (true) {
    const run = await latestRun(editor);
    if (run.state === 'finished') {
      return run;
    }
    assert.equal(run.state, 'running');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

// An FFmpeg that has written half a file and then waits to be stopped.
async function waitingFfmpeg(t: TestContext): Promise<string> {
  const path = await writeFakeFfmpeg('printf partial > "$last"; exec sleep 50');
  t.after(() => rm(dirname(path), { recursive: true, force: true }));
  return path;
}

async function untilHalfWritten(folder: string): Promise<void> {
  while (!(await readdir(folder)).some((name) => name.endsWith('.partial'))) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function assertNoHalfFile(folder: string): Promise<void> {
  const names = await readdir(folder);
  assert.ok(names.every((name) => name !== 'video.mp4' && !/\.(partial|tmp)$/.test(name)), names.join(', '));
}

const finishedJob = join(scratch, 'finished');
await cp(markerJob, finishedJob, { recursive: true });
assert.equal(await runCli(['render', finishedJob, '--size', '720p'], silentIo), 0);

// ── From the button to the file ──────────────────────────────────────────────

test('a video without audio is prepared and downloaded, and is outdated after a save', async (t) => {
  const folder = await copyOf(markerJob);
  const editor = await open(t, folder);
  const { fingerprint } = await editor.view();
  assert.deepEqual(await download(editor), { fingerprint, file: null, next: { state: 'ready', hasSound: false } });
  assert.equal((await editor.send('GET', '/download/video.mp4')).status, 404);

  assert.equal((await prepare(editor)).status, 200);
  assert.deepEqual(await finishedRun(editor), { state: 'finished', result: 'done', lines: [] });
  const { file } = await download(editor);
  assert.ok(file !== null);
  assert.deepEqual([file.height, file.seconds, file.hasCaptions, file.hasSound, file.isCurrent], [720, 8, true, false, true]);

  const answer = await editor.send('GET', file.url);
  assert.equal(answer.status, 200);
  assert.equal(answer.headers['content-type'], 'video/mp4');
  assert.match(String(answer.headers['content-disposition']), /^attachment; filename="copy-\d+\.mp4"/);
  assert.equal(Number(answer.headers['content-length']), file.bytes);
  const saved = join(scratch, 'downloaded.mp4');
  await writeFile(saved, answer.text, 'latin1');
  const probed = await probeVideo(saved, DEFAULT_FFMPEG_TOOLS, 30_000);
  assert.ok(probed.status === 'probed');
  assert.deepEqual([probed.probe.codec, probed.probe.frames, probed.probe.height], ['h264', 240, 720]);
  const captions = await editor.send('GET', file.captionsUrl ?? '');
  assert.match(captions.text, /^1\n00:00:00,000 --> /);
  assert.match(String(captions.headers['content-disposition']), /\.srt"/);

  await editor.change('/api/save', saveBody(await editor.view(), { scn_01: 'Other words.' }));
  const outdated = await download(editor);
  assert.equal(outdated.file?.isCurrent, false);
  assert.equal((await editor.send('GET', file.url)).status, 200);
});

test('silent audio is in the file; when it no longer fits, only a video without sound is offered', async (t) => {
  const folder = await copyOf(markerJob);
  assert.equal(await runCli(['voice', folder, '--driver', 'silence'], silentIo), 0);
  const editor = await open(t, folder);
  assert.deepEqual((await download(editor)).next, { state: 'ready', hasSound: true });
  await prepare(editor);
  assert.equal((await finishedRun(editor)).result, 'done');
  const { file } = await download(editor);
  assert.deepEqual([file?.hasSound, file?.isCurrent], [true, true]);
  const probed = await probeAudio(join(folder, 'video.mp4'), DEFAULT_FFMPEG_TOOLS, 30_000);
  assert.ok(probed.status === 'probed');
  assert.ok(Math.abs(probed.probe.durationSeconds - (file?.seconds ?? 0)) < 0.05);

  await editor.change('/api/save', saveBody(await editor.view(), { scn_01: 'Other words.' }));
  const { file: earlier, next } = await download(editor);
  assert.equal(earlier?.isCurrent, false);
  assert.ok(next.state === 'only_without_sound');
  assert.match(next.problems.join('\n'), /scene 1/i);
  assert.doesNotMatch(next.problems.join('\n'), /--no-voice/);

  // The rule of `render`: refused with sound, before the earlier video is touched.
  await prepare(editor);
  assert.equal((await finishedRun(editor)).result, 'failed');
  assert.equal((await editor.send('GET', '/download/video.mp4')).status, 200);
  await prepare(editor, true);
  assert.equal((await finishedRun(editor)).result, 'done');
  const silent = await download(editor);
  assert.deepEqual([silent.file?.hasSound, silent.file?.isCurrent], [false, true]);
});

test('a file that render made with other options is compared with the same options', async (t) => {
  const folder = await copyOf(markerJob);
  assert.equal(await runCli(['render', folder, '--size', '720p', '--no-burned-captions', '--watermark', 'Draft'], silentIo), 0);
  const { file } = await download(await open(t, folder));
  assert.deepEqual([file?.hasCaptions, file?.isCurrent], [false, true]);
});

test('with isolation the video of the page is made in the container only', async (t) => {
  const folder = await copyOf(markerJob);
  const noTools = { ffmpeg: '/no/such/ffmpeg', ffprobe: '/no/such/ffprobe' };
  const dockerFolder = await mkdtemp(join(tmpdir(), 'briefrender-docker-'));
  t.after(() => rm(dockerFolder, { recursive: true, force: true }));
  const editor = await open(t, folder, { tools: noTools, isolation: { docker: await writeDockerWithoutContainer(dockerFolder) } });
  await prepare(editor);
  assert.deepEqual(await finishedRun(editor), { state: 'finished', result: 'done', lines: [] });
  assert.equal((await download(editor)).file?.isCurrent, true);
});

// ── One piece of work, and stopping it ───────────────────────────────────────

test('of two requests one prepares; a save waits its turn, reading goes on, and Stop leaves no half file', async (t) => {
  const folder = await copyOf(markerJob);
  const editor = await open(t, folder, { tools: { ffmpeg: await waitingFfmpeg(t) } });
  const view = await editor.view();
  const body = { base_fingerprint: view.fingerprint, without_sound: false };
  const answers = await Promise.all([1, 2].map(() => editor.change('/api/download/prepare', body)));
  assert.deepEqual(answers.map((answer) => answer.status).sort(), [200, 409]);
  await untilHalfWritten(folder);
  assert.equal((await latestRun(editor)).state, 'running');

  assert.equal((await editor.change('/api/save', saveBody(view, { scn_01: 'Too early.' }))).status, 409);
  assert.equal((await editor.change('/api/voice/free', { base_fingerprint: view.fingerprint, driver: 'silence' })).status, 409);
  assert.equal((await editor.record('scn_01', recording)).status, 409);
  assert.equal((await editor.change('/api/take/use', { base_fingerprint: view.fingerprint, scene_id: 'scn_01', take: 1, accept_other_words: false })).status, 409);
  assert.equal((await editor.view()).fingerprint, view.fingerprint);
  assert.equal((await editor.send('GET', '/api/player')).status, 200);
  assert.equal((await editor.send('GET', '/download/video.mp4')).status, 404);

  assert.equal((await editor.change('/api/download/stop', {})).status, 200);
  assert.deepEqual(await finishedRun(editor), { state: 'finished', result: 'stopped', lines: [] });
  await assertNoHalfFile(folder);
  assert.equal((await editor.change('/api/download/stop', {})).status, 422);
  assert.equal((await editor.change('/api/save', saveBody(view, { scn_01: 'Now it can.' }))).status, 200);
});

test('while a recording is being saved no video is started, and the recording is kept', async (t) => {
  const folder = await copyOf(markerJob);
  // Converts only when the test lets it.
  const goOn = join(folder, 'go-on');
  const slowFfmpeg = await writeFakeFfmpeg(`while [ ! -e "${goOn}" ]; do sleep 0.02; done; exec ffmpeg "$@"`);
  t.after(() => rm(dirname(slowFfmpeg), { recursive: true, force: true }));
  const editor = await openEditor(t, folder, { tools: { ffmpeg: slowFfmpeg }, video: { size: '720p' } });
  const { fingerprint } = await editor.view();
  const saving = editor.record('scn_01', recording);
  let refused = await editor.change('/api/save', {});
  // The recording may not have arrived yet; a save of nothing changes nothing.
  while (refused.status !== 409) {
    refused = await editor.change('/api/save', {});
  }
  assert.equal((await editor.change('/api/download/prepare', { base_fingerprint: fingerprint, without_sound: false })).status, 409);
  assert.equal((await editor.change('/api/download/stop', {})).status, 422);
  assert.deepEqual(await latestRun(editor), { state: 'none' });
  await writeFile(goOn, '');
  assert.equal((await saving).status, 200);
  assert.equal((await editor.view()).scenes[0]?.takes.length, 1);
});

test('takes in use are the sound of the video, and another take makes the file older than the page', async (t) => {
  const folder = await copyOf(markerJob);
  const editor = await open(t, folder);
  const { fingerprint } = await editor.view();
  const use = (sceneId: string, take: number) => editor.change('/api/take/use', { base_fingerprint: fingerprint, scene_id: sceneId, take, accept_other_words: false });
  await editor.record('scn_01', recording);
  assert.equal((await use('scn_01', 1)).status, 200);
  assert.equal((await download(editor)).next.state, 'only_without_sound');
  await editor.record('scn_02', recording);
  assert.equal((await use('scn_02', 1)).status, 200);
  assert.deepEqual((await download(editor)).next, { state: 'ready', hasSound: true });

  await prepare(editor);
  assert.deepEqual(await finishedRun(editor), { state: 'finished', result: 'done', lines: [] });
  const { file } = await download(editor);
  assert.deepEqual([file?.hasSound, file?.isCurrent], [true, true]);

  await editor.record('scn_01', recording.subarray(0, Math.floor(recording.length * 0.7)));
  assert.equal((await download(editor)).file?.isCurrent, true);
  assert.equal((await use('scn_01', 2)).status, 200);
  assert.equal((await download(editor)).file?.isCurrent, false);
});

test('a video whose plan lost the only scene with a face can still be prepared and downloaded', async (t) => {
  const folder = await copyOf(markerJob);
  assert.equal(await runCli(['voice', folder, '--driver', 'silence'], silentIo), 0);
  const voice = JSON.parse(await readFile(join(folder, 'voice.json'), 'utf8'));
  const { scene_id, sha256: audioSha256 } = voice.scenes[1];
  const face = await writeNumberedCamera(folder, `voice/takes/${scene_id}.mp4`, { widthPx: 320, heightPx: 180, pictureCount: 5, audioSha256 });
  const entry = { scene_id, file: face.path, sha256: face.sha256, duration_ms: face.durationMs, width_px: 320, height_px: 180, audio_sha256: audioSha256 };
  await writeFile(join(folder, 'presenter.json'), JSON.stringify({ format: 'briefrender-presenter/1', corner: 'top_left', size: 'small', scenes: [entry] }));
  const plan = JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8'));
  plan.scenes.splice(1, 1);
  await writeFile(join(folder, 'plan.json'), JSON.stringify(plan));

  const editor = await open(t, folder);
  // The audio of that scene stands in the way of the sound only, until the voice is made again.
  assert.equal((await download(editor)).next.state, 'only_without_sound');
  assert.equal(await runCli(['voice', folder, '--driver', 'silence'], silentIo), 0);
  assert.deepEqual((await download(editor)).next, { state: 'ready', hasSound: true });
  assert.equal((await prepare(editor)).status, 200);
  const run = await finishedRun(editor);
  assert.deepEqual([run.result, run.lines], ['done', ['Note: scene "scn_02" is no longer in the plan, so its face is left out.']]);
  const { file } = await download(editor);
  assert.ok(file !== null && file.isCurrent);
  assert.equal((await editor.send('GET', file.url)).status, 200);
});

test('a stop right after the start is heard', async (t) => {
  const folder = await copyOf(finishedJob);
  const editor = await open(t, folder, { tools: { ffmpeg: await waitingFfmpeg(t) } });
  await prepare(editor);
  await editor.change('/api/download/stop', {});
  assert.equal((await finishedRun(editor)).result, 'stopped');
});

for (const [signal, exitCode] of [['SIGINT', 130], ['SIGTERM', 143]] as const) {
  test(`${signal} in the terminal ends the video as render does`, { timeout: 30_000 }, async (t) => {
    const folder = await copyOf(markerJob);
    const editor = await open(t, folder, { tools: { ffmpeg: await waitingFfmpeg(t) } });
    await prepare(editor);
    await untilHalfWritten(folder);
    assert.equal(await editor.server.close(signal), exitCode);
    await assertNoHalfFile(folder);
    assert.match(editor.terminal(), new RegExp(`Interrupted by ${signal}\\. No video was written\\.`));
  });
}

// ── What goes wrong ──────────────────────────────────────────────────────────

test('without FFmpeg, or without drawtext, the page says so and the earlier video stays', async (t) => {
  const noDrawtext = await writeFakeFfmpeg('exit 1', 'case "$*" in *-filters*) "$REAL" "$@" | grep -v " drawtext " ;; *) exec "$REAL" "$@" ;; esac; exit 0');
  t.after(() => rm(dirname(noDrawtext), { recursive: true, force: true }));
  const cases: [string, RegExp][] = [
    [join(scratch, 'no-such-ffmpeg'), /^FFmpeg was not found; install it/],
    [noDrawtext, /lacks the filters drawtext .* install a full FFmpeg build/],
  ];
  for (const [ffmpeg, sentence] of cases) {
    const editor = await open(t, await copyOf(finishedJob), { tools: { ffmpeg } });
    await prepare(editor);
    const run = await finishedRun(editor);
    assert.equal(run.result, 'failed');
    assert.match(run.lines[0] ?? '', sentence);
    assert.equal((await download(editor)).file?.isCurrent, true);
  }
  assert.match(installAdvice('filter_missing', 'darwin').join(), /brew install ffmpeg@6/);
  assert.deepEqual([installAdvice('filter_missing', 'linux'), installAdvice('ffmpeg_failed', 'darwin')], [[], []]);
});

test('a video, caption file or report that leads out of the folder is not sent', async (t) => {
  for (const name of ['video.mp4', 'captions.srt', 'render-report.json']) {
    const folder = await copyOf(finishedJob);
    const editor = await open(t, folder);
    const address = name === 'captions.srt' ? '/download/captions.srt' : '/download/video.mp4';
    assert.equal((await editor.send('GET', address)).status, 200);
    const outside = join(scratch, `outside-${name}`);
    await rename(join(folder, name), outside);
    await symlink(outside, join(folder, name));
    assert.equal((await editor.send('GET', address)).status, 404, name);
  }
});

test('a video that is not the one of the report is not offered', async (t) => {
  const folder = await copyOf(finishedJob);
  const editor = await open(t, folder);
  await writeFile(join(folder, 'video.mp4'), 'something else');
  assert.equal((await download(editor)).file, null);
});

test('another plan, another shape of request, or another sender prepares and stops nothing', async (t) => {
  const folder = await copyOf(finishedJob);
  const editor = await open(t, folder);
  assert.equal((await editor.change('/api/download/prepare', { base_fingerprint: 'other', without_sound: false })).status, 409);
  assert.equal((await editor.change('/api/download/prepare', { without_sound: false, size: '720p' })).status, 422);
  const good = { origin: editor.origin, 'x-script-token': editor.token, 'content-type': 'application/json' };
  const body = JSON.stringify({ base_fingerprint: (await editor.view()).fingerprint, without_sound: false });
  const wrongHeaders: Record<string, string>[] = [{ origin: 'http://evil.example' }, { 'x-script-token': '0'.repeat(64) }, { host: 'evil.example' }];
  for (const wrong of wrongHeaders) {
    for (const path of ['/api/download/prepare', '/api/download/stop']) {
      assert.equal((await editor.send('POST', path, { ...good, ...wrong }, body)).status, 403, path);
    }
  }
  for (const path of ['/api/download', '/api/download/run', '/download/video.mp4', '/download/captions.srt']) {
    assert.equal((await editor.send('GET', path, { host: 'evil.example' })).status, 403);
  }
  assert.deepEqual(await latestRun(editor), { state: 'none' });
});

test('the file has the name of the video, in a header that no name can break', () => {
  assert.equal(attachmentHeader('/videos/week 12', '.mp4'), `attachment; filename="week 12.mp4"; filename*=UTF-8''week%2012.mp4`);
  const strange = attachmentHeader('/videos/Q3 "é"\r\nx: (1)', '.mp4');
  assert.equal(strange, `attachment; filename="Q3 -_---x- (1).mp4"; filename*=UTF-8''Q3%20-%C3%A9---x-%20%281%29.mp4`);
});

test('the earlier video and its report are unchanged until render has accepted the plan', async (t) => {
  const folder = await copyOf(finishedJob);
  const before = await readFile(join(folder, 'video.mp4'));
  const editor = await open(t, folder);
  await rm(join(folder, 'assets'), { recursive: true });
  assert.equal((await download(editor)).next.state, 'refused');
  await prepare(editor);
  const run = await finishedRun(editor);
  assert.equal(run.result, 'failed');
  assert.match(run.lines.join('\n'), /Nothing was written/);
  assert.deepEqual(await readFile(join(folder, 'video.mp4')), before);
});

test('the page is told which plan the file was compared with, also when it changed after the start', async (t) => {
  const folder = await copyOf(finishedJob);
  const editor = await open(t, folder);
  const shown = (await editor.view()).fingerprint;
  assert.equal((await download(editor)).fingerprint, shown);

  await prepare(editor);
  const planPath = join(folder, 'plan.json');
  const plan = JSON.parse(await readFile(planPath, 'utf8')) as { revision: number };
  await writeFile(planPath, JSON.stringify({ ...plan, revision: plan.revision + 1 }));
  await finishedRun(editor);
  assert.notEqual((await download(editor)).fingerprint, shown);

  await writeFile(planPath, 'not a plan');
  const unreadable = await download(editor);
  assert.equal(unreadable.fingerprint, null);
  assert.equal(unreadable.next.state, 'refused');
});
