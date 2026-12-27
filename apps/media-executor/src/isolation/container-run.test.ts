// How the container is started and stopped, with a stand-in for the Docker program. What a real
// container can reach is tested in real-container.test.ts.
import assert from 'node:assert/strict';
import { chmod, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { withTempDir } from '../testing/temp-dir.ts';
import { containerArguments, runInContainer } from './container-run.ts';
import type { ContainerRun, ContainerTask } from './container-run.ts';
import { readUntrustedFile } from './read-untrusted-file.ts';

// Writes a shell script that stands in for Docker. It notes its arguments and environment, and
// `body` is what it does for `docker run`.
async function runWithFakeDocker(folder: string, body: string, limits: Partial<ContainerTask> = {}): Promise<{ run: ContainerRun; calls: string[] }> {
  const docker = join(folder, 'docker');
  const log = join(folder, 'calls');
  await writeFile(docker, `#!/bin/sh\necho "$@" >> '${log}'\nenv > '${folder}/environment'\nif [ "$1" = ps ]; then echo "expired-one 1\nstill-at-work 99999999999"; exit 0; fi\nif [ "$1" = rm ]; then echo "$4"; exit 0; fi\n${body}\n`);
  await chmod(docker, 0o755);
  const task = { docker, image: 'an-image', command: ['true'], input: Buffer.from('in'), timeoutMs: 20_000, maxOutputBytes: 1000, ...limits };
  const run = await runInContainer(task);
  return { run, calls: (await readFile(log, 'utf8')).trim().split('\n') };
}

test('the container gets no folder, no network and no value from this computer', () => {
  const args = containerArguments({ image: 'an-image', command: ['node', 'task.ts'], timeoutMs: 1000 }, 'a-name');
  for (const needed of ['--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--user=65534:65534', '--pull=never', '--log-driver=none']) {
    assert.ok(args.includes(needed), needed);
  }
  const opensAWayIn = /^(-v|--volume|--mount|--privileged|--env-file|--device|--publish|-p|--pid(=|$)|--cap-add)/;
  assert.deepEqual(args.filter((arg) => opensAWayIn.test(arg)), []);
  // The only variables passed are the proxy ones, and each is empty.
  const variables = args.filter((_, index) => args[index - 1] === '--env');
  assert.ok(variables.every((variable) => /_proxy=$/i.test(variable)));
});

test('bytes go in and come out unchanged', async () => {
  await withTempDir(async (folder) => {
    const input = Buffer.from([0, 255, 10, 13]);
    const { run } = await runWithFakeDocker(folder, 'cat', { input });
    assert.deepEqual(run, { outcome: 'finished', output: input });
  });
});

test('the Docker program is not given the keys this process holds', async () => {
  process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
  try {
    await withTempDir(async (folder) => {
      await runWithFakeDocker(folder, 'cat');
      assert.doesNotMatch(await readFile(join(folder, 'environment'), 'utf8'), /test-key-not-real/);
    });
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
  }
});

test('a container that takes too long, or answers too much, is removed by its name', async () => {
  await withTempDir(async (folder) => {
    const { run, calls } = await runWithFakeDocker(folder, 'exec sleep 60', { timeoutMs: 200 });
    assert.equal(run.outcome, 'timed_out');
    const name = /--name=(\S+)/.exec(calls[2] ?? '')?.[1];
    assert.equal(calls[3], `rm --force --volumes ${name}`);
  });
  await withTempDir(async (folder) => {
    const { run, calls } = await runWithFakeDocker(folder, 'exec cat /dev/zero');
    assert.equal(run.outcome, 'output_too_large');
    assert.match(calls[3] ?? '', /^rm --force --volumes briefrender-read-/);
  });
});

test('a stopped run ends at once, also when something it started holds its output open', async () => {
  await withTempDir(async (folder) => {
    const startedAt = Date.now();
    // Not `exec`: the sleep is a child of the script and keeps the pipes after the script is killed.
    const { run } = await runWithFakeDocker(folder, 'sleep 30; true', { timeoutMs: 200 });
    assert.equal(run.outcome, 'timed_out');
    assert.ok(Date.now() - startedAt < 10_000);
  });
});

test('an interruption stops the run', async () => {
  await withTempDir(async (folder) => {
    const { run, calls } = await runWithFakeDocker(folder, 'exec sleep 30', { signal: AbortSignal.timeout(300) });
    assert.equal(run.outcome, 'interrupted');
    assert.match(calls.at(-1) ?? '', /^rm --force --volumes briefrender-read-/);
  });
});

test('an interruption while old containers are looked for counts too', async () => {
  await withTempDir(async (folder) => {
    const { run, calls } = await runWithFakeDocker(folder, 'cat', { signal: AbortSignal.abort() });
    assert.equal(run.outcome, 'interrupted');
    assert.deepEqual(calls.filter((call) => call.startsWith('run ')), []);
  });
});

test('a run first removes containers whose time is over, and no other', async () => {
  await withTempDir(async (folder) => {
    const { calls } = await runWithFakeDocker(folder, 'cat');
    assert.match(calls[0] ?? '', /^ps /);
    assert.equal(calls[1], 'rm --force --volumes expired-one');
    assert.match(calls[2] ?? '', /^run /);
    assert.equal(calls.length, 3);
  });
});

test('without Docker, or without the image, the file is not opened and nothing is written', async () => {
  await withTempDir(async (folder) => {
    const file = new TextEncoder().encode('any file');
    const noDocker = await readUntrustedFile(file, 'deck.pptx', { outputDir: folder, docker: join(folder, 'missing') });
    assert.deepEqual([noDocker.status, 'code' in noDocker && noDocker.code], ['failed', 'docker_missing']);
    assert.deepEqual(await readdir(folder), []);

    const { run } = await runWithFakeDocker(folder, 'echo "No such image: an-image" >&2; exit 125');
    assert.deepEqual(run, { outcome: 'failed', exitCode: 125, stderr: 'No such image: an-image\n' });
  });
});
