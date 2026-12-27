// Stops a real `render` process with each signal while its FFmpeg is running. The FFmpeg is a
// stand-in that writes a partial video and its process id, and then waits.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { writeFakeFfmpeg } from '../../media-executor/src/testing/fake-ffmpeg.ts';
import { writeMarkerJob } from '../../media-executor/src/testing/marker-job.ts';

const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url));
const scratch = await mkdtemp(join(tmpdir(), 'briefrender-interrupt-test-'));
after(() => rm(scratch, { recursive: true, force: true }));
const markerJob = join(scratch, 'job');
await writeMarkerJob(markerJob);

function isRunning(processId: number): boolean {
  try {
    // Signal 0 sends nothing; it only checks that the process exists.
    process.kill(processId, 0);
    return true;
  } catch {
    return false;
  }
}

async function readWhenWritten(path: string): Promise<string> {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    const text = await readFile(path, 'utf8').catch(() => '');
    if (text.endsWith('\n')) return text;
    await wait(50);
  }
  throw new Error(`${path} was not written`);
}

for (const [signal, expectedExitCode] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]] as const) {
  test(`${signal} stops FFmpeg, leaves no temporary files and exits with ${expectedExitCode}`, { timeout: 60_000 }, async () => {
    const folder = join(scratch, signal);
    const temporaryFolder = join(scratch, `${signal}-tmp`);
    const pidFile = join(scratch, `${signal}.pid`);
    await cp(markerJob, folder, { recursive: true });
    await mkdir(temporaryFolder);
    const fake = await writeFakeFfmpeg(`printf partial > "$last"; echo $$ > '${pidFile}'; exec sleep 50`);
    const environment = { PATH: `${dirname(fake)}${delimiter}${process.env.PATH}`, TMPDIR: temporaryFolder };
    const render = spawn(process.execPath, [MAIN, 'render', folder, '--size', '720p'], { env: environment, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    render.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    const ended = new Promise<number | null>((resolve) => render.on('close', resolve));
    let ffmpegProcessId = 0;
    try {
      ffmpegProcessId = Number(await readWhenWritten(pidFile));
      render.kill(signal);
      assert.equal(await ended, expectedExitCode, stderr);
      assert.equal(stderr, `Interrupted by ${signal}. No video was written.\n`);
      assert.equal(isRunning(ffmpegProcessId), false, 'FFmpeg is still running');
      const files = await readdir(folder);
      assert.ok(!files.includes('video.mp4') && files.every((name) => !name.endsWith('.partial') && !name.endsWith('.tmp')), files.join(', '));
      assert.deepStrictEqual(await readdir(temporaryFolder), []);
    } finally {
      render.kill('SIGKILL');
      if (ffmpegProcessId > 0 && isRunning(ffmpegProcessId)) process.kill(ffmpegProcessId, 'SIGKILL');
      await rm(dirname(fake), { recursive: true, force: true });
    }
  });
}
