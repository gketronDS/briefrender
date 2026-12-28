// What a real container can reach. These tests need Docker and the app image, so they run only
// when BRIEFRENDER_READER_IMAGE names an image that is on this computer (docs/untrusted-files.md).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { decomposeFile } from '../decompose-file.ts';
import { decomposePptx } from '../decompose-pptx.ts';
import { readFixtureDeck } from '../testing/fixture-decks.ts';
import { codeCell, notebookBytes, PNG_BASE64, printed, shown } from '../testing/notebook.ts';
import { pdfBytes } from '../testing/pdf.ts';
import { withTempDir } from '../testing/temp-dir.ts';
import { DEFAULT_ENCODER_SETTINGS, OUTPUT_SIZES } from '../../../../packages/render/src/ffmpeg/run-plan.ts';
import { CAPTION_FONT_PATH } from '../../../../packages/render/src/font-metrics.ts';
import { writeToneClip } from '../testing/audio.ts';
import { writeNumberedCamera } from '../testing/camera-file.ts';
import { compileMarkerJob, writeMarkerJob } from '../testing/marker-job.ts';
import { runInContainer } from './container-run.ts';
import type { ContainerRun, ContainerTask } from './container-run.ts';
import { exportVideoInContainer, findContainerExportProblem } from './export-in-container.ts';
import { findIsolationProblem } from './isolation-problem.ts';
import { readUntrustedFile, readUntrustedSource } from './read-untrusted-file.ts';

const image = process.env.BRIEFRENDER_READER_IMAGE ?? '';
const options = { skip: image === '' ? 'BRIEFRENDER_READER_IMAGE is not set' : false };

// Runs a line of JavaScript in the container, as a hostile file that took over the reader would.
function runHostileCode(code: string, limits: Partial<ContainerTask> = {}): Promise<ContainerRun> {
  const command = ['node', '--input-type=module', '--eval', code];
  return runInContainer({ docker: 'docker', image, command, input: new Uint8Array(), timeoutMs: 60_000, maxOutputBytes: 100_000, ...limits });
}

const LOOK_AROUND = `
  import { readFileSync, writeFileSync } from 'node:fs';
  import { connect } from 'node:net';
  import { networkInterfaces } from 'node:os';
  const attempt = (action) => { try { action(); return 'worked'; } catch (error) { return error.code; } };
  const status = readFileSync('/proc/self/status', 'utf8');
  const connection = await new Promise((resolve) => {
    const socket = connect({ host: '1.1.1.1', port: 443, timeout: 5000 });
    for (const event of ['connect', 'timeout']) socket.on(event, () => { socket.destroy(); resolve(event); });
    socket.on('error', (error) => resolve(error.code));
  });
  console.log(JSON.stringify({
    connection,
    networks: Object.keys(networkInterfaces()).filter((name) => name !== 'lo'),
    environment: process.env,
    user: process.getuid(),
    capabilities: /CapEff:\\s*(\\w+)/.exec(status)[1],
    newPrivileges: /NoNewPrivs:\\s*(\\d)/.exec(status)[1],
    writeToApp: attempt(() => writeFileSync('/app/changed', '')),
    writeToRoot: attempt(() => writeFileSync('/changed', '')),
    dockerSocket: attempt(() => readFileSync('/var/run/docker.sock')),
  }));`;

test('code that takes over the container finds no network, keys, rights or files', options, async () => {
  process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
  try {
    const run = await runHostileCode(LOOK_AROUND);
    assert.equal(run.outcome, 'finished', JSON.stringify(run));
    const found = JSON.parse(run.output.toString('utf8')) as Record<string, unknown>;
    assert.equal(found.connection, 'ENETUNREACH');
    assert.deepEqual(found.networks, []);
    assert.doesNotMatch(JSON.stringify(found.environment), /test-key-not-real/);
    assert.equal(found.user, 65534);
    assert.match(String(found.capabilities), /^0+$/);
    assert.equal(found.newPrivileges, '1');
    assert.equal(found.writeToApp, 'EROFS');
    assert.equal(found.writeToRoot, 'EROFS');
    assert.equal(found.dockerSocket, 'ENOENT');
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
  }
});

function namesOfOurContainers(): string {
  return execFileSync('docker', ['ps', '--all', '--filter', 'name=briefrender-read-', '--format', '{{.Names}}'], { encoding: 'utf8' });
}

test('code that never ends, floods the output or eats memory is stopped, and no container is left', options, async () => {
  assert.equal((await runHostileCode('for (;;) {}', { timeoutMs: 3000 })).outcome, 'timed_out');
  const flood = "const { writeSync } = await import('node:fs'); for (;;) try { writeSync(1, 'x'.repeat(65536)); } catch {}";
  assert.equal((await runHostileCode(flood)).outcome, 'output_too_large');
  const eatMemory = 'const kept = []; for (;;) kept.push(Buffer.alloc(100_000_000, 1));';
  // 137: killed by the memory limit.
  const memoryRun = await runHostileCode(eatMemory);
  assert.equal(memoryRun.outcome === 'failed' && memoryRun.exitCode, 137);
  assert.equal(namesOfOurContainers(), '');
});

test('a container that is stopped while it is still being made is not left behind', options, async () => {
  for (const timeoutMs of [30, 60, 100, 150, 250]) {
    await runHostileCode('for (;;) {}', { timeoutMs });
  }
  assert.equal(namesOfOurContainers(), '');
});

test('a deck read in the container is the deck a direct read gives, with a picture of every slide', options, async () => {
  const bytes = await readFixtureDeck('groups-and-pictures');
  await withTempDir(async (folder) => {
    const isolated = await readUntrustedFile(bytes, 'deck.pptx', { outputDir: join(folder, 'isolated'), image });
    assert.equal(isolated.status, 'read', JSON.stringify(isolated));
    assert.equal(isolated.slideImages.status, 'rendered', JSON.stringify(isolated.slideImages));
    const direct = await decomposePptx(bytes, 'deck.pptx', { outputDir: join(folder, 'direct'), renderSlideImages: false });
    assert.deepEqual(isolated.deck.elements, direct.deck.elements);
    for (const unit of isolated.deck.units) {
      assert.ok(unit.background?.path);
      assert.ok((await readFile(join(folder, 'isolated', unit.background.path))).length > 0);
    }
  });
});

test('a PDF is read in the container, with a picture of every page', options, async () => {
  const bytes = pdfBytes([{ texts: [{ text: 'Sales rose by 12% in May', x: 72, y: 700 }] }, {}]);
  await withTempDir(async (outputDir) => {
    const read = await readUntrustedFile(bytes, 'report.pdf', { outputDir, image });
    assert.equal(read.status, 'read', JSON.stringify(read));
    assert.equal(read.slideImages.status, 'rendered', JSON.stringify(read.slideImages));
    assert.deepEqual(Object.values(read.deck.elements).map((element) => element.text), ['Sales rose by 12% in May']);
    assert.equal(read.deck.units.length, 2);
    for (const unit of read.deck.units) {
      assert.ok(unit.background?.path);
      assert.ok((await readFile(join(outputDir, unit.background.path))).length > 0);
    }
  });
});

test('a notebook read in the container is the deck a direct read gives, with its saved chart', options, async () => {
  const bytes = notebookBytes([codeCell('plot(sales)', 1, [printed('42 shops'), shown({ 'image/png': PNG_BASE64 })])]);
  await withTempDir(async (folder) => {
    const isolated = await readUntrustedFile(bytes, 'results.ipynb', { outputDir: join(folder, 'isolated'), image });
    assert.equal(isolated.status, 'read', JSON.stringify(isolated));
    const direct = await decomposeFile(bytes, 'results.ipynb', { outputDir: join(folder, 'direct') });
    assert.deepEqual(isolated.deck, direct.deck);
    const chart = Object.values(isolated.deck.elements).find((element) => element.raster !== null)?.raster;
    assert.ok(chart?.path);
    assert.deepEqual(await readFile(join(folder, 'isolated', chart.path)), Buffer.from(PNG_BASE64, 'base64'));
  });
});

test('a web page is read in the container', options, async () => {
  await withTempDir(async (outputDir) => {
    const page = Buffer.from('<title>Plans</title><p>Two plans.</p>');
    const source = { filename: 'plans', contentType: 'text/html', url: 'https://example.com/plans', readAt: '2026-01-02T03:04:05.000Z' };
    const read = await readUntrustedSource(page, source, { outputDir, image });
    assert.ok(read.status === 'document', JSON.stringify(read));
    assert.deepEqual(read.material.passages.map(({ text, url }) => [text, url]), [['Two plans.', 'https://example.com/plans']]);
  });
});

test('a missing image is noticed, and this one can be used', options, async () => {
  assert.equal(await findIsolationProblem({ image }), null);
  assert.match((await findIsolationProblem({ image: 'briefrender-no-such-image:local' })) ?? '', /cannot be used/);
});

test('a video with sound and a face is made in the container, and hostile files are only refused', options, async () => {
  await withTempDir(async (jobFolder) => {
    await writeMarkerJob(jobFolder);
    const sounds = await Promise.all(['scn_01', 'scn_02', 'scn_03'].map(async (id) => [id, await writeToneClip(jobFolder, `voice/${id}.wav`, 440, 700)] as const));
    const clips = new Map(sounds);
    const face = await writeNumberedCamera(jobFolder, 'voice/face.mp4', { widthPx: 640, heightPx: 480, pictureCount: 21, audioSha256: clips.get('scn_01')?.sha256 ?? '' });
    const manifest = await compileMarkerJob(jobFolder, { burnedCaptions: true, watermarkText: null }, clips, { corner: 'top_left', size: 'small', faces: new Map([['scn_01', face]]) });
    const request = { jobFolder, manifest, size: OUTPUT_SIZES['720p'], encoder: DEFAULT_ENCODER_SETTINGS, outputFileName: 'video.mp4', fontPath: CAPTION_FONT_PATH };
    assert.equal(await findContainerExportProblem(request, { image }), null);
    const made = await exportVideoInContainer(request, { image });
    assert.ok(made.status === 'exported', JSON.stringify(made));
    assert.equal(made.probe.frames, manifest.total_frames);
    assert.deepEqual((await readFile(made.videoPath)).subarray(4, 8).toString(), 'ftyp');

    // A playlist under the name of a sound: FFmpeg would open the files that it names.
    await writeFile(join(jobFolder, 'voice/scn_02.wav'), '#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n');
    const refused = await exportVideoInContainer(request, { image });
    assert.ok(refused.status === 'failed' && refused.code === 'ffmpeg_failed', JSON.stringify(refused));
    assert.equal(namesOfOurContainers(), '');
  });
});
