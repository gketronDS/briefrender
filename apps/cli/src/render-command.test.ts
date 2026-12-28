// Runs the render command in-process on a marker job folder, always at 720p to stay quick.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFile, cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { parseRenderManifest } from '../../../packages/contracts/src/render-manifest.ts';
import { MARKER_PICTURE_4X3, writeMarkerJob } from '../../media-executor/src/testing/marker-job.ts';
import { assertFfmpegInstalled } from '../../media-executor/src/testing/markers.ts';
import { writeDockerWithoutContainer } from '../../media-executor/src/testing/stand-in-docker.ts';
import { parseRenderArguments, RENDER_USAGE_LINE, reportJson, runRenderCommand } from './render-command.ts';
import { sampleRenderManifest } from '../../../packages/contracts/src/testing/sample-render-manifest.ts';
import type { CliIo } from './cli.ts';

await assertFfmpegInstalled();

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-render-test-'));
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

async function render(argv: string[], options: Parameters<typeof runRenderCommand>[2] = {}): Promise<CommandRun> {
  let stdout = '';
  let stderr = '';
  const io: CliIo = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const exitCode = await runRenderCommand(argv, io, options);
  return { exitCode, stdout, stderr };
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8')) as unknown;
}

test('render writes the manifest, the video, both caption files and the report', async () => {
  const folder = await freshJob();
  const run = await render([folder, '--size', '720p']);
  assert.equal(run.exitCode, 0, run.stderr);
  const manifest = parseRenderManifest(await readJson(join(folder, 'manifest.json')));
  assert.equal(manifest.total_frames, 240);
  assert.ok((await readFile(join(folder, 'captions.vtt'), 'utf8')).startsWith('WEBVTT\n\n1\n00:00:00.000 --> '));
  assert.ok((await readFile(join(folder, 'captions.srt'), 'utf8')).startsWith('1\n00:00:00,000 --> '));
  const report = (await readJson(join(folder, 'render-report.json'))) as Record<string, unknown>;
  assert.equal(report.frames, 240);
  assert.equal(report.width, 1280);
  assert.equal((report.encoder as { name: string }).name, 'libx264');
  assert.equal(report.burned_captions, true);
  const manifestSha256 = createHash('sha256').update(await readFile(join(folder, 'manifest.json'))).digest('hex');
  assert.equal(report.manifest_sha256, manifestSha256);
  assert.ok(run.stdout.includes('Exported '), run.stdout);
  assert.ok(run.stdout.includes('Captions: 2 cues, burned in'), run.stdout);
  assert.ok(run.stdout.startsWith('Manifest plan_markers: 3 scenes, 240 frames (8.00 s) at 30 fps\n'), run.stdout);
  const files = await readdir(folder);
  assert.ok(files.includes('video.mp4'));
  assert.ok(files.every((name) => !name.endsWith('.tmp') && !name.endsWith('.partial')), files.join(', '));
});

test('render changes neither deck.json nor plan.json', async () => {
  const folder = await freshJob();
  const deckBefore = await readFile(join(folder, 'deck.json'));
  const planBefore = await readFile(join(folder, 'plan.json'));
  const run = await render([folder, '--size', '720p', '--no-burned-captions']);
  assert.equal(run.exitCode, 0, run.stderr);
  assert.deepStrictEqual(await readFile(join(folder, 'deck.json')), deckBefore);
  assert.deepStrictEqual(await readFile(join(folder, 'plan.json')), planBefore);
});

test('render refuses slides with no pictures and writes nothing', async () => {
  const folder = await freshJob();
  const deck = (await readJson(join(folder, 'deck.json'))) as { units: { background: unknown }[] };
  for (const unit of deck.units) {
    unit.background = null;
  }
  await writeFile(join(folder, 'deck.json'), JSON.stringify(deck));
  const before = (await readdir(folder)).sort();
  const run = await render([folder, '--size', '720p']);
  assert.equal(run.exitCode, 1);
  assert.ok(run.stderr.startsWith('Cannot render: 3 problem(s) found. Nothing was written.\n'), run.stderr);
  assert.ok(run.stderr.includes('  Scene scn_01 needs the picture of slide unit_1'), run.stderr);
  assert.deepStrictEqual((await readdir(folder)).sort(), before);
});

test('a long list of problems is cut short', async () => {
  const folder = await freshJob();
  const plan = (await readJson(join(folder, 'plan.json'))) as { scenes: { id: string; source_unit_id: string }[] };
  const [scene] = plan.scenes;
  assert.ok(scene !== undefined);
  plan.scenes = Array.from({ length: 25 }, (_, index) => ({ ...scene, id: `scn_${index}`, source_unit_id: 'unit_gone' }));
  await writeFile(join(folder, 'plan.json'), JSON.stringify(plan));
  const run = await render([folder, '--size', '720p']);
  assert.equal(run.exitCode, 1);
  const lines = run.stderr.split('\n');
  assert.equal(lines[0], 'Cannot render: 25 problem(s) found. Nothing was written.');
  assert.match(lines[20] ?? '', /^ {2}Scene scn_19 shows unit_gone/);
  assert.deepEqual(lines.slice(21), ['  and 5 more', '']);
});

test('render refuses two scenes with the same id in one plain line and writes nothing', async () => {
  const folder = await freshJob();
  const plan = (await readJson(join(folder, 'plan.json'))) as { scenes: { id: string }[] };
  const [first, second] = plan.scenes;
  assert.ok(first !== undefined && second !== undefined);
  second.id = first.id;
  await writeFile(join(folder, 'plan.json'), JSON.stringify(plan));
  const before = (await readdir(folder)).sort();
  const run = await render([folder, '--size', '720p']);
  assert.equal(run.exitCode, 1);
  const expected = `Cannot render: 1 problem(s) found. Nothing was written.\n  Scene ${JSON.stringify(first.id)} appears more than once in plan.json; run the plan step again.\n`;
  assert.equal(run.stderr, expected);
  assert.equal(run.stdout, '');
  assert.deepStrictEqual((await readdir(folder)).sort(), before);
});

// The file outside is not a picture, so the old answer, "is not a PNG file", showed it was read.
test('a picture that links out of the job folder is refused without being read', async () => {
  const folder = await freshJob();
  const outside = join(scratch, 'outside.txt');
  await writeFile(outside, 'not a picture');
  await rm(join(folder, MARKER_PICTURE_4X3));
  await symlink(outside, join(folder, MARKER_PICTURE_4X3));
  const before = (await readdir(folder)).sort();
  const run = await render([folder, '--size', '720p']);
  assert.equal(run.exitCode, 1);
  const expected = `Cannot render: 1 problem(s) found. Nothing was written.\n  The picture ${MARKER_PICTURE_4X3} leads outside the job folder; refusing to read it.\n`;
  assert.equal(run.stderr, expected);
  assert.deepStrictEqual((await readdir(folder)).sort(), before);
});

test('render without FFmpeg says so and writes no video', async () => {
  const folder = await freshJob();
  const run = await render([folder, '--size', '720p'], { tools: { ffmpeg: join(scratch, 'no-such-ffmpeg') } });
  assert.equal(run.exitCode, 1);
  assert.ok(run.stderr.startsWith('Export failed: FFmpeg was not found; '), run.stderr);
  const files = await readdir(folder);
  assert.ok(!files.includes('video.mp4'));
  assert.ok(files.includes('manifest.json'));
});

// The old video and report would not match the new manifest and captions, so a rerun removes
// them before it exports; when that export fails, neither is left behind.
test('a failed rerun leaves no video.mp4 and no render-report.json from the earlier render', async () => {
  const folder = await freshJob();
  const first = await render([folder, '--size', '720p']);
  assert.equal(first.exitCode, 0, first.stderr);
  assert.ok((await readdir(folder)).includes('video.mp4'));
  const rerun = await render([folder, '--size', '720p', '--watermark', 'Second try'], { tools: { ffmpeg: join(scratch, 'no-such-ffmpeg') } });
  assert.equal(rerun.exitCode, 1);
  assert.ok(rerun.stderr.startsWith('Export failed: FFmpeg was not found; '), rerun.stderr);
  const files = await readdir(folder);
  assert.ok(!files.includes('video.mp4'), files.join(', '));
  assert.ok(!files.includes('render-report.json'), files.join(', '));
  const manifest = parseRenderManifest(await readJson(join(folder, 'manifest.json')));
  assert.equal(manifest.watermark?.text, 'Second try');
});

// A folder named captions.vtt makes the writing fail part of the way through.
test('a rerun that fails while writing leaves no old video beside a new manifest', async () => {
  const folder = await freshJob();
  const first = await render([folder, '--size', '720p']);
  assert.equal(first.exitCode, 0, first.stderr);
  const oldManifest = await readFile(join(folder, 'manifest.json'), 'utf8');
  await rm(join(folder, 'captions.vtt'));
  await mkdir(join(folder, 'captions.vtt'));
  const rerun = await render([folder, '--size', '720p', '--watermark', 'Second try']);
  assert.equal(rerun.exitCode, 1);
  assert.match(rerun.stderr, /^Cannot write output: .+ \([A-Z_]+\)\n$/);
  const files = await readdir(folder);
  const manifestIsNew = files.includes('manifest.json') && (await readFile(join(folder, 'manifest.json'), 'utf8')) !== oldManifest;
  assert.ok(!(manifestIsNew && files.includes('video.mp4')), files.join(', '));
  assert.ok(files.every((name) => !name.endsWith('.tmp')), files.join(', '));
});

// kill -9 while the files are being replaced leaves such files; they are ours by name.
test('a render removes the temporary files of a killed render, and nothing else', async () => {
  const folder = await freshJob();
  const leftovers = ['manifest.json', 'captions.vtt', 'captions.srt', 'render-report.json'].map((name) => `${name}.0123456789ab.tmp`);
  const notOurs = ['manifest.json.notours.tmp', 'notes.txt.0123456789ab.tmp', 'manifest.json.0123456789ab.tmp.txt'];
  for (const name of [...leftovers, ...notOurs]) {
    await writeFile(join(folder, name), 'left over');
  }
  const run = await render([folder, '--size', '720p'], { tools: { ffmpeg: join(scratch, 'no-such-ffmpeg') } });
  assert.ok(run.stderr.startsWith('Export failed: FFmpeg was not found; '), run.stderr);
  const files = await readdir(folder);
  assert.deepStrictEqual(leftovers.filter((name) => files.includes(name)), []);
  assert.deepStrictEqual(notOurs.filter((name) => files.includes(name)), notOurs);
});

test('a refused rerun removes nothing', async () => {
  const folder = await freshJob();
  const first = await render([folder, '--size', '720p', '--no-burned-captions']);
  assert.equal(first.exitCode, 0, first.stderr);
  const before = (await readdir(folder)).sort();
  const refused = await render([folder, '--size', '720p', '--watermark', 'x'.repeat(80)]);
  assert.equal(refused.exitCode, 1);
  assert.ok(refused.stderr.startsWith('Cannot render: 1 problem(s) found. Nothing was written.\n'), refused.stderr);
  assert.deepStrictEqual((await readdir(folder)).sort(), before);
});

// The old video could not be made again from the changed picture, so it must survive the refusal.
test('a rerun with a changed picture is refused and keeps the earlier render', async () => {
  const folder = await freshJob();
  const first = await render([folder, '--size', '720p']);
  assert.equal(first.exitCode, 0, first.stderr);
  const before = (await readdir(folder)).sort();
  const oldManifest = await readFile(join(folder, 'manifest.json'), 'utf8');
  await appendFile(join(folder, MARKER_PICTURE_4X3), 'x');
  const refused = await render([folder, '--size', '720p', '--watermark', 'Second try']);
  assert.equal(refused.exitCode, 1);
  assert.equal(
    refused.stderr,
    'Cannot render: 1 problem(s) found. Nothing was written.\n' +
      `  The picture ${MARKER_PICTURE_4X3} for scene scn_02 is not the one deck.json names (its sha256 is different); run decompose again.\n`,
  );
  assert.deepStrictEqual((await readdir(folder)).sort(), before);
  assert.equal(await readFile(join(folder, 'manifest.json'), 'utf8'), oldManifest);
});

test('a folder named video.mp4 in the way ends in one plain line, not a stack trace', async () => {
  const folder = await freshJob();
  await mkdir(join(folder, 'video.mp4'));
  const run = await render([folder, '--size', '720p']);
  assert.equal(run.exitCode, 1);
  assert.match(run.stderr, /^Cannot write output: .+ \([A-Z_]+\)\n$/);
  assert.ok((await readdir(folder)).includes('video.mp4'));
});

test('--no-burned-captions and --watermark are recorded', async () => {
  const folder = await freshJob();
  const run = await render([folder, '--size', '720p', '--no-burned-captions', '--watermark', 'Made with Briefrender']);
  assert.equal(run.exitCode, 0, run.stderr);
  const manifest = parseRenderManifest(await readJson(join(folder, 'manifest.json')));
  assert.equal(manifest.captions.burned_in, false);
  assert.equal(manifest.watermark?.text, 'Made with Briefrender');
  const report = (await readJson(join(folder, 'render-report.json'))) as Record<string, unknown>;
  assert.equal(report.burned_captions, false);
  assert.equal(report.watermark, 'Made with Briefrender');
  assert.ok(run.stdout.includes('Captions: 2 cues, sidecar files only'), run.stdout);
});

test('usage errors exit 2', async () => {
  for (const argv of [[], [markerJob, '--watermark', '  '], [markerJob, '--size', '4k'], [markerJob, '--colour']]) {
    const run = await render(argv);
    assert.equal(run.exitCode, 2, JSON.stringify(argv));
    assert.equal(run.stderr, `${RENDER_USAGE_LINE}\n`);
  }
});

test('parseRenderArguments defaults to 1080p with captions burned in', () => {
  assert.deepStrictEqual(parseRenderArguments(['job']), { folder: 'job', size: '1080p', burnedCaptions: true, watermarkText: null, noVoice: false, isolated: false });
  assert.equal(parseRenderArguments(['job', '--no-voice'])?.noVoice, true);
  assert.equal(parseRenderArguments(['job', '--isolated'])?.isolated, true);
});

test('a missing plan.json is Cannot read plan', async () => {
  const folder = await freshJob();
  await rm(join(folder, 'plan.json'));
  const run = await render([folder]);
  assert.equal(run.exitCode, 1);
  assert.equal(run.stderr, `Cannot read plan: ${join(folder, 'plan.json')} (ENOENT)\n`);
});

test('a plan with no duration is not a video plan', async () => {
  const folder = await freshJob();
  const plan = (await readJson(join(folder, 'plan.json'))) as { scenes: Record<string, unknown>[] };
  delete plan.scenes[0]?.duration;
  await writeFile(join(folder, 'plan.json'), JSON.stringify(plan));
  const run = await render([folder]);
  assert.equal(run.exitCode, 1);
  assert.ok(run.stderr.startsWith(`Cannot read plan: ${join(folder, 'plan.json')} is not a video plan (scenes.0.duration: `), run.stderr);
});

// The report records the encoder settings the export was given, not the defaults.
test('the report records the encoder the export used', () => {
  const manifest = sampleRenderManifest();
  const encoder = { encoder: 'libx264', preset: 'ultrafast', crf: 28, tune: 'film', pixelFormat: 'yuv420p' as const };
  const exported = {
    status: 'exported' as const,
    videoPath: 'video.mp4',
    encoder,
    build: { version: '6.1.1', configuration: '--enable-libx264' },
    probe: { codec: 'h264', width: 1280, height: 720, pixelFormat: 'yuv420p', frameRate: '30/1', frames: 240, durationSeconds: 8, colour: 'tv bt709 bt709 bt709' },
    fileSizeBytes: 1000,
    wallClockMs: 1500,
  };
  const report = reportJson(manifest, 'abc', exported);
  assert.deepStrictEqual(report.encoder, { name: 'libx264', preset: 'ultrafast', crf: 28, tune: 'film', pixel_format: 'yuv420p' });
});

test('with --isolated this computer\'s FFmpeg is not started, and the video is the same', async () => {
  const [direct, folder] = [await freshJob(), await freshJob()];
  assert.equal((await render([direct, '--size', '720p'])).exitCode, 0);
  const tools = { ffmpeg: '/no/such/ffmpeg', ffprobe: '/no/such/ffprobe' };
  const run = await render([folder, '--size', '720p', '--isolated'], { tools, isolation: { docker: await writeDockerWithoutContainer(scratch) } });
  assert.equal(run.exitCode, 0, run.stderr);
  assert.deepEqual(await readFile(join(folder, 'video.mp4')), await readFile(join(direct, 'video.mp4')));
  const withoutTime = (report: unknown) => ({ ...(report as object), wall_clock_seconds: 0 });
  assert.deepEqual(withoutTime(await readJson(join(folder, 'render-report.json'))), withoutTime(await readJson(join(direct, 'render-report.json'))));
});

test('with --isolated and no Docker the earlier video stays, and FFmpeg is not used instead', async () => {
  const folder = await freshJob();
  await writeFile(join(folder, 'video.mp4'), 'earlier');
  const before = await readdir(folder);
  const run = await render([folder, '--isolated'], { isolation: { docker: join(scratch, 'no-such-docker') } });
  assert.equal(run.exitCode, 1);
  assert.match(run.stderr, /^Cannot render: 1 problem.*\n  Docker was not found/);
  assert.equal(await readFile(join(folder, 'video.mp4'), 'utf8'), 'earlier');
  assert.deepEqual(await readdir(folder), before);
});
