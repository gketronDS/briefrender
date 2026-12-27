// Runs the real command with stand-ins for `docker` and `open`. No container is ever started.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { dockerEnvironment } from '../try-loop/environment.ts';
import { BRANCH, isRunning, makeWorld, removeTemplate, until } from '../try-loop/testing/try-world.ts';
import type { Loop, World } from '../try-loop/testing/try-world.ts';
import { LOCAL_SERVICES } from './services.ts';

const LOCAL_FOR_TESTS = fileURLToPath(new URL('./testing/local-for-tests.ts', import.meta.url));
const REPOSITORY = fileURLToPath(new URL('../../', import.meta.url));
const run = promisify(execFile);

// Writes down each call and its environment. Files in the world's folder decide how it behaves.
const dockerCode = (world: string) => `#!/bin/sh
cd '${world}'
echo "$*" >> docker.log
echo "$OLDPWD" > docker-folder
/usr/bin/env > docker-environment
case "$*" in
  info*) if [ -e docker-runs ]; then echo 29.0.0; else echo 'cannot connect' >&2; exit 1; fi;;
  *' up -d')
    if [ -e up-fails ]; then echo 'TOP-SECRET is not valid' >&2; exit 1; fi
    if [ -e up-hangs ]; then echo $$ > up-process; exec /bin/sleep 60; fi;;
  *' stop') if [ -e stop-fails ]; then echo 'TOP-SECRET is not valid' >&2; exit 1; fi;;
esac
`;
const openCode = (world: string) => `#!/bin/sh
cd '${world}'
echo "$*" >> open.log
if [ ! -e open-does-nothing ]; then : > docker-runs; fi
`;

interface Options {
  installed?: boolean;
  running?: boolean;
  envFile?: boolean;
}

class LocalWorld {
  readonly world: World;
  readonly programs: string;
  readonly serviceFolder: string;
  // Where the stand-in for Langfuse answers.
  address = '';

  constructor(world: World) {
    this.world = world;
    this.programs = join(world.folder, 'programs');
    this.serviceFolder = join(world.checkout, 'infra/langfuse');
  }

  async build(t: TestContext, options: Options): Promise<void> {
    await mkdir(this.programs);
    await mkdir(this.serviceFolder, { recursive: true });
    // The only folder on PATH, so that a real Docker on this computer is never found.
    const { stdout: git } = await run('sh', ['-c', 'command -v git']);
    await symlink(git.trim(), join(this.programs, 'git'));
    await writeFile(join(this.programs, 'open'), openCode(this.world.folder), { mode: 0o755 });
    if (options.installed !== false) {
      await writeFile(join(this.programs, 'docker'), dockerCode(this.world.folder), { mode: 0o755 });
    }
    if (options.running !== false) await this.mark('docker-runs');
    if (options.envFile !== false) await writeFile(join(this.serviceFolder, '.env'), 'POSTGRES_PASSWORD=TOP-SECRET\n');

    const server = createServer((_request, response) => {
      const isReady = this.isMarked('langfuse-answers');
      void isReady.then((ready) => response.writeHead(ready ? 200 : 503, { connection: 'close' }).end());
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    this.address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  async mark(name: string): Promise<void> {
    await writeFile(join(this.world.folder, name), '');
  }

  async isMarked(name: string): Promise<boolean> {
    return await access(join(this.world.folder, name)).then(() => true, () => false);
  }

  async log(name: string): Promise<string> {
    return await readFile(join(this.world.folder, name), 'utf8').catch(() => '');
  }

  // `args` stand in place of the job folder and the branch.
  start(args = [this.world.jobFolder, '--branch', BRANCH, '--port', String(this.world.port)], more: { platform?: string; limitMs?: number; env?: NodeJS.ProcessEnv } = {}): Loop {
    const limitMs = more.limitMs ?? 10_000;
    const settings = {
      services: [{ ...LOCAL_SERVICES[0], address: this.address }],
      platform: more.platform ?? 'linux',
      times: { lookEveryMs: 50, sayEveryMs: 300, dockerLimitMs: limitMs, answerLimitMs: limitMs },
    };
    return this.world.run(LOCAL_FOR_TESTS, settings, args, { PATH: this.programs, ...more.env });
  }
}

async function makeLocalWorld(t: TestContext, options: Options = {}): Promise<LocalWorld> {
  const local = new LocalWorld(await makeWorld(t));
  await local.build(t, options);
  return local;
}

after(removeTemplate);

describe('npm run local', { concurrency: 6, timeout: 60_000 }, () => {
  test('starts Langfuse from the user\'s own checkout, and the page; Ctrl-C ends the page only', async (t) => {
    const local = await makeLocalWorld(t);
    const loop = local.start(undefined, { env: { ANTHROPIC_API_KEY: 'k', POSTGRES_PASSWORD: 'other', COMPOSE_FILE: '/x' } });
    await local.world.pageIs('v1');
    await loop.says('Running ');
    const compose = `compose --project-directory ${local.serviceFolder}`;
    await until('docker up', async () => (await local.log('docker.log')).includes(`${compose} up -d\n`));
    assert.equal(loop.count('Langfuse answers'), 0);
    await local.mark('langfuse-answers');
    await loop.says(`Langfuse answers at ${local.address}`);

    assert.equal(await local.log('docker-folder'), `${local.serviceFolder}\n`);

    const environment = await local.log('docker-environment');
    assert.match(environment, /^PATH=/m);
    assert.doesNotMatch(environment, /^(ANTHROPIC_API_KEY|POSTGRES_PASSWORD|COMPOSE_FILE)=/m);

    assert.equal(await loop.stop(), 0);
    assert.match(loop.output, /\nLangfuse goes on running in Docker\. To stop it: npm run local -- stop\nStopped: you pressed Ctrl-C\.\n$/);
    assert.doesNotMatch(await local.log('docker.log'), / (stop|down)\b/);
  });

  test('without the .env file says how to make it, leaves Docker alone, and runs the page', async (t) => {
    const local = await makeLocalWorld(t, { envFile: false });
    const loop = local.start();
    await local.world.pageIs('v1');
    await loop.says('Langfuse is not started: infra/langfuse/.env is missing.');
    await loop.says('node infra/langfuse/make-env.ts');
    await assert.rejects(access(join(local.serviceFolder, '.env')));
    assert.equal(await local.log('docker.log'), '');
    await loop.stop();
    assert.equal(loop.count('goes on running'), 0);
  });

  test('without Docker the page runs', async (t) => {
    const local = await makeLocalWorld(t, { installed: false });
    const loop = local.start();
    await local.world.pageIs('v1');
    await loop.says('Docker is not installed');
  });

  test('on a Mac opens Docker and waits for it, while the page runs already', async (t) => {
    const local = await makeLocalWorld(t, { running: false });
    await local.mark('open-does-nothing');
    await local.mark('langfuse-answers');
    const loop = local.start(undefined, { platform: 'darwin', env: { ELEVENLABS_API_KEY: 'k' } });
    await loop.says('Docker is not running, so it is being opened');
    await local.world.pageIs('v1');
    await loop.says('Still waiting for Docker');
    assert.equal(await local.log('open.log'), '-a Docker\n');
    await local.mark('docker-runs');
    await loop.says('Langfuse answers');
  });

  test('gives up on a Docker that does not get ready; the page runs on', async (t) => {
    const local = await makeLocalWorld(t, { running: false });
    await local.mark('open-does-nothing');
    const loop = local.start(undefined, { platform: 'darwin', limitMs: 200 });
    await loop.says('Docker is still not ready');
    await local.world.pageIs('v1');
    assert.doesNotMatch(await local.log('docker.log'), /compose/);
  });

  test('elsewhere does not open anything, and says how to start Docker', async (t) => {
    const local = await makeLocalWorld(t, { running: false });
    const loop = local.start();
    await loop.says('sudo systemctl start docker');
    await local.world.pageIs('v1');
    assert.equal(await local.log('open.log'), '');
  });

  test('a service that does not start is said without Docker\'s output, which can hold a password', async (t) => {
    const local = await makeLocalWorld(t);
    await local.mark('up-fails');
    const loop = local.start();
    await loop.says('Docker could not start Langfuse');
    await local.world.pageIs('v1');
    await loop.stop();
    assert.equal(loop.count('TOP-SECRET'), 0);
    assert.equal(loop.count('Langfuse may be running in part'), 1);
  });

  test('says how to look when Langfuse does not answer in time', async (t) => {
    const local = await makeLocalWorld(t);
    const loop = local.start(undefined, { limitMs: 200 });
    await loop.says('docker compose --project-directory infra/langfuse logs');
    await local.world.pageIs('v1');
  });

  test('Ctrl-C while Docker is downloading leaves no process behind', async (t) => {
    const local = await makeLocalWorld(t);
    await local.mark('up-hangs');
    const loop = local.start();
    await local.world.pageIs('v1');
    await loop.says('Docker is still starting Langfuse');
    const processId = Number(await until('docker', async () => (await local.log('up-process')).trim()));
    assert.equal(await loop.stop(), 0);
    await until('docker has ended', () => !isRunning(processId));
    assert.equal(loop.count('Langfuse may be running in part'), 1);
  });

  test('without a folder uses the usual one, and says how to make it', async (t) => {
    const local = await makeLocalWorld(t);
    const home = join(local.world.folder, 'home');
    const args = ['--branch', BRANCH, '--port', String(local.world.port)];
    const refused = local.start(args, { env: { HOME: home } });
    assert.equal(await refused.ended, 1);
    assert.match(refused.output, /npm run cli -- brief .* --out ~\/briefrender-videos\/first\n.*npm run cli -- plan ~\/briefrender-videos\/first --stand-in\nStopped: .*has no deck\.json/);
    assert.equal(await local.log('docker.log'), '');

    const folder = join(home, 'briefrender-videos/first');
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'deck.json'), '{}');
    await writeFile(join(folder, 'plan.json'), '{}');
    local.start(args, { env: { HOME: home } });
    assert.equal((await local.world.pageIs('v1')).jobFolder, folder);
  });

  test('stop stops the services and nothing else', async (t) => {
    const local = await makeLocalWorld(t);
    const loop = local.start(['stop']);
    assert.equal(await loop.ended, 0);
    assert.match(loop.output, /^Stopped: Langfuse\. .*data/m);
    const calls = (await local.log('docker.log')).trim().split('\n').filter((line) => line.startsWith('compose'));
    assert.deepEqual(calls, [`compose --project-directory ${local.serviceFolder} stop`]);
    await assert.rejects(access(local.world.trying));

    await local.mark('stop-fails');
    const failing = local.start(['stop']);
    assert.equal(await failing.ended, 1);
    assert.match(failing.output, /^Stopped: Docker could not stop Langfuse/m);
    assert.equal(failing.count('TOP-SECRET'), 0);
  });

  test('stop with nothing to stop says so, and does not open Docker', async (t) => {
    const local = await makeLocalWorld(t, { running: false });
    const loop = local.start(['stop'], { platform: 'darwin' });
    assert.equal(await loop.ended, 0);
    assert.match(loop.output, /^Stopped: Docker is not running/m);
    assert.equal(await local.log('open.log'), '');

    await rm(join(local.serviceFolder, '.env'));
    await local.mark('docker-runs');
    const never = local.start(['stop']);
    assert.equal(await never.ended, 0);
    assert.match(never.output, /^Stopped: .*infra\/langfuse\/\.env is missing/m);
  });

  test('bad usage shows the usage line', async (t) => {
    const local = await makeLocalWorld(t);
    for (const args of [['stop', 'x'], ['a', 'b'], ['--force']]) {
      const loop = local.start(args);
      assert.equal(await loop.ended, 2);
      assert.match(loop.output, /^Usage: npm run local -- /m);
      assert.match(loop.output, /^Stopped: /m);
    }
  });
});

test('no variable of the shell can replace a value of the real compose file', async () => {
  for (const service of LOCAL_SERVICES) {
    const compose = await readFile(join(REPOSITORY, service.folder, 'docker-compose.yml'), 'utf8');
    const names = [...compose.matchAll(/\$\{(\w+)/g)].map((match) => match[1] as string);
    assert.ok(names.length > 0);
    const shell = Object.fromEntries(names.map((name) => [name, 'from the shell']));
    assert.deepEqual(dockerEnvironment(shell), {});
  }
});

test('the real Langfuse entry fits its compose file', async () => {
  const [langfuse] = LOCAL_SERVICES;
  assert.ok(langfuse !== undefined);
  const compose = await readFile(join(REPOSITORY, langfuse.folder, 'docker-compose.yml'), 'utf8');
  assert.ok(compose.includes(`127.0.0.1:${new URL(langfuse.address).port}:`));
});
