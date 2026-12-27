// The script command as a person runs it: in a process of its own, until Ctrl-C.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { writeMarkerJob } from '../../media-executor/src/testing/marker-job.ts';
import { parseScriptArguments, runScriptCommand, SCRIPT_USAGE_LINE } from './script-command.ts';

const MAIN_TS_PATH = fileURLToPath(new URL('./main.ts', import.meta.url));

test('the arguments are a folder and a port', () => {
  assert.deepEqual(parseScriptArguments(['job']), { folder: 'job', port: 4180 });
  assert.deepEqual(parseScriptArguments(['job', '--port', '0']), { folder: 'job', port: 0 });
  for (const argv of [[], [' '], ['a', 'b'], ['a', '--port', '65536'], ['a', '--port', '-1'], ['a', '--port', 'x'], ['a', '--port', ''], ['a', '--open']]) {
    assert.equal(parseScriptArguments(argv), null, argv.join(' '));
  }
});

test('bad usage and a missing folder end the command at once', async () => {
  let stderr = '';
  const io = { stdout: { write: () => true }, stderr: { write: (text: string) => (stderr += text) } };
  const environment = { env: {}, fetch: globalThis.fetch };
  assert.equal(await runScriptCommand([], io, environment), 2);
  assert.equal(await runScriptCommand([join(tmpdir(), 'no-such-job')], io, environment), 1);
  assert.match(stderr, new RegExp(`^${SCRIPT_USAGE_LINE.replace(/[[\]]/g, '\\$&')}\nCannot open the job folder: .* \\(ENOENT\\)\n$`));
});

test('it prints its address, answers there, and ends with 0 on Ctrl-C', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-script-command-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeMarkerJob(folder);
  const child = spawn(process.execPath, [MAIN_TS_PATH, 'script', folder, '--port', '0'], { env: { PATH: process.env.PATH } });
  t.after(() => child.kill('SIGKILL'));
  let stdout = '';
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  await new Promise<void>((resolve, reject) => {
    child.once('exit', () => reject(new Error(`ended early: ${stderr}`)));
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.includes('\n')) resolve();
    });
  });
  const address = /open (http:\/\/127\.0\.0\.1:\d+\/) in your browser/.exec(stdout)?.[1] ?? assert.fail(stdout);
  assert.match(await (await fetch(address)).text(), /<title>Script editor<\/title>/);
  child.removeAllListeners('exit');
  child.kill('SIGINT');
  assert.deepEqual(await once(child, 'exit'), [0, null]);
  // No warning about how the page's code is prepared.
  assert.equal(stderr, '');
});
