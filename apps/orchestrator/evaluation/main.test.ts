// The real `evaluate` program in a process of its own: which tracking choice it follows, and
// that the traces have left before it ends. The server is one of the test's own on this machine.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { TestContext } from 'node:test';
import { newRepositoryDatasetFolder, sampleCase, sampleManifest, writeDataset } from './testing/sample-dataset.ts';

const MAIN = join(import.meta.dirname, 'main.ts');
const REFUSE_LANGFUSE = new URL('../gateway/testing/refuse-langfuse.ts', import.meta.url).href;
const KEYS = { LANGFUSE_PUBLIC_KEY: 'public-not-real', LANGFUSE_SECRET_KEY: 'secret-not-real' };

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-evaluate-main-'));
// In the repository's own folder, so that the text of its case is recorded.
const datasetFolder = await newRepositoryDatasetFolder();
after(async () => {
  await rm(scratch, { recursive: true, force: true });
  await rm(datasetFolder, { recursive: true, force: true });
});
await writeDataset(datasetFolder, sampleManifest(['a']), { a: sampleCase('a') });

async function startServer(t: TestContext, status = 200) {
  const bodies: string[] = [];
  const server = http.createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => (body += chunk));
    request.on('end', () => {
      bodies.push(body);
      response.statusCode = status;
      response.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const { port } = server.address() as AddressInfo;
  return { address: `http://127.0.0.1:${port}`, bodies };
}

// A home folder of the test's own, which is also where the command is started.
async function newHome(settingsText?: string): Promise<string> {
  const home = await mkdtemp(join(scratch, 'home-'));
  if (settingsText !== undefined) {
    await mkdir(join(home, '.config', 'briefrender'), { recursive: true });
    await writeFile(join(home, '.config', 'briefrender', 'settings.json'), settingsText);
  }
  return home;
}

function run(mode: string, home: string, env: Record<string, string>, nodeArguments: string[] = []) {
  return new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve) => {
    const options = { cwd: home, env: { PATH: process.env.PATH, HOME: home, ...env } };
    const child = execFile(process.execPath, [...nodeArguments, MAIN, datasetFolder, mode], options, (_error, stdout, stderr) => {
      resolve({ exitCode: child.exitCode ?? -1, stdout, stderr });
    });
  });
}

for (const [name, settingsText, variables] of [
  ['the settings file', '{"tracking": "off"}', {}],
  ['DO_NOT_TRACK', undefined, { DO_NOT_TRACK: '1' }],
] as const) {
  test(`tracking turned off by ${name}: nothing connects and no library is loaded`, async (t) => {
    const server = await startServer(t);
    const home = await newHome(settingsText);
    const env = { ...KEYS, LANGFUSE_BASE_URL: server.address, ...variables };

    const standIn = await run('--stand-in', home, env, ['--import', REFUSE_LANGFUSE]);
    assert.equal(standIn.exitCode, 0, standIn.stderr);
    assert.equal((await readdir(join(home, 'evaluation-results'))).length, 1);

    const push = await run('--push', home, env, ['--import', REFUSE_LANGFUSE]);
    assert.equal(push.exitCode, 1);
    assert.equal(push.stderr, 'Tracking is turned off, and that also turns off pushing to Langfuse. Nothing was sent.\n');
    assert.deepEqual(server.bodies, []);
  });
}

test('a damaged settings file stops both ways of sending', async (t) => {
  const server = await startServer(t);
  const home = await newHome('{"tracking": "off"');
  for (const mode of ['--stand-in', '--push']) {
    const { exitCode, stderr } = await run(mode, home, { ...KEYS, LANGFUSE_BASE_URL: server.address });
    assert.equal(exitCode, 1);
    assert.match(stderr, /^Cannot tell whether you turned tracking off: .* Nothing was (run|sent)\.\n$/);
  }
  assert.deepEqual(server.bodies, []);
});

test('with tracking set up the traces, with the text, have arrived when the program ends', async (t) => {
  const server = await startServer(t);
  const { exitCode, stdout, stderr } = await run('--stand-in', await newHome(), { ...KEYS, LANGFUSE_BASE_URL: server.address });
  assert.equal(exitCode, 0, stderr);
  assert.equal(stderr, '');
  assert.ok(stdout.startsWith(`Tracing this evaluation to ${server.address} `), stdout);
  const sent = server.bodies.join('\n');
  assert.ok(sent.includes('briefrender.evaluation_case') && sent.includes('Old files still crash'));
});

test('traces that the server refuses are one sentence, and the results are still written', async (t) => {
  const server = await startServer(t, 401);
  const home = await newHome();
  const { exitCode, stderr } = await run('--stand-in', home, { ...KEYS, LANGFUSE_BASE_URL: server.address });
  assert.equal(exitCode, 0);
  assert.match(stderr, /^The trace of this run could not be sent to .* \(HTTP 401\)\. The run itself is not affected\.\n$/);
  assert.equal((await readdir(join(home, 'evaluation-results'))).length, 1);
});
