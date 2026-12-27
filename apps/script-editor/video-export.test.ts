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
import { writeFakeFfmpeg } from '../media-executor/src/testing/fake-ffmpeg.ts';
import { writeMarkerJob } from '../media-executor/src/testing/marker-job.ts';
import type { DownloadReply, DownloadView, VideoRunView } from './script-types.ts';
import { openEditor, saveBody } from './testing/editor-client.ts';
import type { EditorClient, EditorOptions } from './testing/editor-client.ts';
import { installAdvice } from './video-export.ts';
import { attachmentHeader } from './video-file.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-script-download-'));
after(() => rm(scratch, { recursive: true, force: true }));
const markerJob = join(scratch, 'marker');
await writeMarkerJob(markerJob);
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
  assert.deepEqual(await download(editor), { file: null, next: { state: 'ready', hasSound: false } });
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
