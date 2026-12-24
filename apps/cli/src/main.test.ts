// What only main.ts does, tested in a child process: it sends the traces before the process
// ends. The Langfuse server is a small stand-in on this machine, and the keys are made up.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readReferenceDeckJson } from '../../media-executor/src/testing/fixture-decks.ts';

const MAIN_TS_PATH = fileURLToPath(new URL('./main.ts', import.meta.url));

// Runs `plan --stand-in` with tracing to a server that answers with `answer`.
async function runTracedPlan(t: TestContext, answer: RequestListener): Promise<{ exitCode: number; stdout: string; stderr: string; address: string }> {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-main-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, 'deck.json'), JSON.stringify(await readReferenceDeckJson('charts')));

  const server = createServer(answer);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const env = {
    PATH: process.env.PATH,
    BRIEFRENDER_TRACING: 'langfuse',
    LANGFUSE_BASE_URL: address,
    LANGFUSE_PUBLIC_KEY: 'public-not-real',
    LANGFUSE_SECRET_KEY: 'secret-not-real',
  };
  const child = spawn(process.execPath, [MAIN_TS_PATH, 'plan', folder, '--stand-in'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill('SIGKILL'));
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (text: string) => (stdout += text));
  child.stderr.setEncoding('utf8').on('data', (text: string) => (stderr += text));
  const [exitCode] = (await once(child, 'close')) as [number];
  return { exitCode, stdout, stderr, address };
}

test('a short traced run sends its traces before the process ends', { timeout: 60_000 }, async (t) => {
  const requestedPaths: (string | undefined)[] = [];
  const run = await runTracedPlan(t, (request, response) => {
    requestedPaths.push(request.url);
    request.resume().on('end', () => response.end('{}'));
  });

  assert.equal(run.exitCode, 0, run.stderr);
  assert.equal(run.stderr, '');
  assert.deepEqual(requestedPaths, ['/api/public/otel/v1/traces']);
});

test('a server that never answers costs one line and a short wait, not the run', { timeout: 60_000 }, async (t) => {
  // The request is read but never answered, so its connection stays open.
  const run = await runTracedPlan(t, (request) => request.resume());

  assert.equal(run.exitCode, 0, run.stderr);
  assert.ok(run.stderr.startsWith(`The traces could not be sent to ${run.address} (`), run.stderr);
  assert.ok(run.stderr.endsWith('). The run itself is not affected.\n'), run.stderr);
  assert.equal(run.stderr.split('\n').length, 2, run.stderr);
  assert.match(run.stdout, /Wrote .*plan\.json/);
});
