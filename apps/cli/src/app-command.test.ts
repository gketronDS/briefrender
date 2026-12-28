// The app command as a person runs it: in a process of its own, until Ctrl-C.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { writeMarkerJob } from '../../media-executor/src/testing/marker-job.ts';
import { APP_USAGE_LINE, environmentForNewVideos, parseAppArguments, runAppCommand } from './app-command.ts';
import { runCli } from './cli.ts';

const MAIN_TS_PATH = fileURLToPath(new URL('./main.ts', import.meta.url));
const scratch = await realpath(await mkdtemp(join(tmpdir(), 'briefrender-app-command-')));
after(() => rm(scratch, { recursive: true, force: true }));

test('the arguments are a folder and a port, and both have a default', () => {
  assert.deepEqual(parseAppArguments([]), { videosFolder: join(homedir(), 'briefrender-videos'), isNamed: false, port: 4181, isolated: false });
  assert.deepEqual(parseAppArguments(['videos', '--port', '0', '--isolated']), { videosFolder: resolve('videos'), isNamed: true, port: 0, isolated: true });
  for (const argv of [[''], [' '], ['a', 'b'], ['--port', '65536'], ['--port', 'x'], ['--open']]) {
    assert.equal(parseAppArguments(argv), null, argv.join(' '));
  }
});

test('a new video is made without a key, and LangSmith is still noticed', async () => {
  const given = { ANTHROPIC_API_KEY: 'a', ELEVENLABS_API_KEY: 'b', LANGFUSE_SECRET_KEY: 'c', LANGSMITH_TRACING: 'true' };
  const { env, fetch: noNetwork, onInterrupt } = environmentForNewVideos(given);
  assert.deepEqual(Object.entries(env).filter(([, value]) => value !== undefined), [['LANGSMITH_TRACING', 'true']]);
  assert.equal(onInterrupt, undefined);
  await assert.rejects(noNetwork('http://127.0.0.1/'), /without the network/);
});

test('bad usage, a missing folder and a file end the command at once, with one sentence', async () => {
  const environment = { env: {}, fetch: globalThis.fetch };
  async function errorOf(argv: string[]): Promise<[number, string]> {
    let stderr = '';
    const io = { stdout: { write: () => true }, stderr: { write: (text: string) => (stderr += text) } };
    return [await runAppCommand(argv, io, environment, runCli), stderr];
  }
  assert.deepEqual(await errorOf(['a', 'b']), [2, `${APP_USAGE_LINE}\n`]);
  const missing = join(scratch, 'nowhere');
  assert.deepEqual(await errorOf([missing]), [1, `There is no folder ${missing}; make it, or name the folder that holds your videos.\n`]);
  const file = join(scratch, 'a-file');
  await writeFile(file, '');
  const [exitCode, stderr] = await errorOf([file]);
  assert.equal(exitCode, 1);
  assert.match(stderr, /^Cannot read the videos folder .*a-file \(ENOTDIR\)\.\n$/);
});

test('it prints its address, lists the videos of the home folder once there are some, and ends with 0 on Ctrl-C', async (t) => {
  const child = spawn(process.execPath, [MAIN_TS_PATH, 'app', '--port', '0'], { env: { PATH: process.env.PATH, HOME: scratch } });
  t.after(() => child.kill('SIGKILL'));
  let stdout = '';
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  await new Promise<void>((resolveStarted, reject) => {
    child.once('exit', () => reject(new Error(`ended early: ${stderr}`)));
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.includes('\n')) resolveStarted();
    });
  });
  const address = /open (http:\/\/127\.0\.0\.1:\d+\/) in your browser\. Press Ctrl-C here to end it\./.exec(stdout)?.[1] ?? assert.fail(stdout);
  assert.match(await (await fetch(address)).text(), /<h1>Your videos<\/h1>/);
  const list = async () => (await (await fetch(`${address}api/projects`)).json()) as { projects: { id: string; title: string }[] };
  // The default folder is not there yet, and looking at the list does not make it.
  const videos = join(scratch, 'briefrender-videos');
  const empty = await list();
  assert.deepEqual(empty.projects, []);
  await assert.rejects(access(videos), /ENOENT/);
  await mkdir(videos);
  await writeMarkerJob(join(videos, 'my-video'));
  const { projects } = await list();
  assert.deepEqual(projects.map(({ title }) => title), ['my-video']);
  assert.match(await (await fetch(`${address}projects/${projects[0]?.id}/`)).text(), /<title>Script editor<\/title>/);
  child.removeAllListeners('exit');
  child.kill('SIGINT');
  assert.deepEqual(await once(child, 'exit'), [0, null]);
  assert.equal(stderr, '');
});

test('a link is asked for with the network, and without any key', async (t) => {
  const asked: { address: string; headers: string }[] = [];
  const github = (async (address: string | URL, init?: RequestInit) => {
    asked.push({ address: String(address), headers: JSON.stringify([...new Headers(init?.headers)]) });
    return Response.json([{ name: 'one.ipynb', type: 'file' }]);
  }) as typeof fetch;
  const videos = await mkdtemp(join(scratch, 'links-'));
  let end = () => {};
  const onInterrupt = (listener: (signal: 'SIGINT') => void) => ((end = () => listener('SIGINT')), () => {});
  let started: (address: string) => void = () => {};
  const isListening = new Promise<string>((resolveStarted) => (started = resolveStarted));
  const io = { stdout: { write: (text: string) => started(/http:\S+/.exec(text)?.[0] ?? '') }, stderr: { write: (text: string) => assert.fail(text) } };
  const env = { GITHUB_TOKEN: 'test-key-not-real', ANTHROPIC_API_KEY: 'test-key-not-real' };
  const running = runAppCommand([videos, '--port', '0'], io, { env, fetch: github, onInterrupt }, runCli);
  t.after(() => end());
  const { origin } = new URL(await isListening);

  const token = /name="script-token" content="([0-9a-f]{64})"/.exec(await (await fetch(`${origin}/new`)).text())?.[1] ?? '';
  const words = { title: 'Notes', fileName: null, link: 'https://github.com/a/b/tree/main/notes', wholeFolder: false };
  const headers = { origin, 'x-script-token': token, 'content-type': 'application/octet-stream', 'x-new-video': encodeURIComponent(JSON.stringify(words)) };
  assert.equal((await fetch(`${origin}/api/new-video`, { method: 'POST', headers })).status, 202);
  while (!(await (await fetch(`${origin}/api/new-video`)).text()).includes('one.ipynb')) {
    await new Promise((resolveLater) => setTimeout(resolveLater, 20));
  }
  end();
  assert.equal(await running, 0);
  assert.deepEqual(asked.map(({ address }) => address), ['https://api.github.com/repos/a/b/contents/notes?ref=main']);
  assert.ok(!asked[0]?.headers.includes('test-key-not-real'));
});
