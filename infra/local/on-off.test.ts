// Runs the real commands `on` and `off` with stand-ins for `docker`, `open` and `pbcopy`. No
// container is ever started.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { access, mkdir, readdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { closeSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createSocketServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { dockerEnvironment } from '../try-loop/environment.ts';
import { askLoopToEnd, lookAtLoop, takeLoopLock } from '../try-loop/loop-lock.ts';
import { BRANCH, isRunning, makeWorld, pageCode, removeTemplate, until } from '../try-loop/testing/try-world.ts';
import type { Loop, World } from '../try-loop/testing/try-world.ts';
import { keepLogSmall, openNewLog } from './log-file.ts';
import { answers } from './answers.ts';
import { LOCAL_DATABASE_URL, LOCAL_SERVICES, POSTGRES } from './services.ts';
import { readValue } from './sign-in.ts';

const ON = fileURLToPath(new URL('./testing/on-for-tests.ts', import.meta.url));
const OFF = fileURLToPath(new URL('./testing/off-for-tests.ts', import.meta.url));
// The version that people had before there was `on` and `off`.
const FIRST_PUBLISHED = 'd8fed4d';
const PASSWORD = 'TOP-SECRET-2';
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

// Keeps what it is given, and writes down how it was called.
const pbcopyCode = (world: string) => `#!/bin/sh
echo "called with: $*" >> '${world}/pbcopy.log'
exec /bin/cat > '${world}/clipboard'
`;

interface Options {
  mac?: boolean;
  installed?: boolean;
  running?: boolean;
  envFile?: boolean;
}

class LocalWorld {
  readonly world: World;
  readonly programs: string;
  readonly serviceFolder: string;
  readonly stateFolder: string;
  readonly logPath: string;
  // The folder with the videos.
  readonly videos: string;
  // Where the stand-in for Langfuse answers.
  address = '';
  // Where the stand-in for PostgreSQL answers; nowhere until `addDatabase`.
  databaseAddress = '127.0.0.1:1';
  private hasDatabase = false;

  constructor(world: World) {
    this.world = world;
    this.programs = join(world.folder, 'programs');
    this.serviceFolder = join(world.checkout, 'infra/langfuse');
    this.stateFolder = join(world.checkout, '.git/briefrender-try');
    this.logPath = join(world.home, 'briefrender.log');
    this.videos = join(world.folder, 'my videos');
    world.beforeRemove = () => this.endLoop();
  }

  async build(t: TestContext, options: Options): Promise<void> {
    await mkdir(this.programs);
    await mkdir(this.serviceFolder, { recursive: true });
    // The only folder on PATH, so that a real Docker on this computer is never found.
    const { stdout: git } = await run('sh', ['-c', 'command -v git']);
    await symlink(git.trim(), join(this.programs, 'git'));
    await writeFile(join(this.programs, 'open'), openCode(this.world.folder), { mode: 0o755 });
    if (options.mac !== false) await writeFile(join(this.programs, 'pbcopy'), pbcopyCode(this.world.folder), { mode: 0o755 });
    if (options.installed !== false) {
      await writeFile(join(this.programs, 'docker'), dockerCode(this.world.folder), { mode: 0o755 });
    }
    if (options.running !== false) await this.mark('docker-runs');
    if (options.envFile !== false) await writeFile(join(this.serviceFolder, '.env'), `POSTGRES_PASSWORD=TOP-SECRET\nLANGFUSE_INIT_USER_EMAIL=owner@example.com\nLANGFUSE_INIT_USER_PASSWORD=${PASSWORD}\n`);

    const server = createServer((_request, response) => {
      const isReady = this.isMarked('langfuse-answers');
      void isReady.then((ready) => response.writeHead(ready ? 200 : 503, { connection: 'close' }).end());
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    this.address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  // Puts PostgreSQL on the list of services. It answers while there is the file `postgres-answers`.
  async addDatabase(t: TestContext): Promise<void> {
    this.hasDatabase = true;
    await mkdir(join(this.world.checkout, POSTGRES.folder), { recursive: true });
    const server = createSocketServer((socket) => {
      socket.on('error', () => {});
      socket.once('data', () => void this.isMarked('postgres-answers').then((isUp) => (isUp ? socket.end('N') : socket.destroy())));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    this.databaseAddress = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  // Pushes a version that saves projects. Its `project migrate` writes down its environment and
  // fails while there is the file `migrate-fails` or `starting-up`, or hangs while there is
  // `migrate-hangs`.
  async pushProjectVersion(version: string): Promise<void> {
    const file = (name: string) => JSON.stringify(join(this.world.folder, name));
    const migrate = `
import { appendFileSync, existsSync } from 'node:fs';
if (process.argv[2] === 'project') {
  appendFileSync(${file('migrate.log')}, '${version} ' + process.argv.slice(3).join(' ') + ' ' + process.env.BRIEFRENDER_DATABASE_URL + '\\n');
  if (existsSync(${file('migrate-hangs')})) { console.error('Waiting for the database ...'); await new Promise((resolve) => setTimeout(resolve, 600_000)); }
  if (existsSync(${file('starting-up')})) { console.error('The database cannot be reached (57P03).'); process.exit(1); }
  if (existsSync(${file('migrate-fails')})) { console.error('The tables are in the way.'); process.exit(1); }
  console.log('Applied 0001_first.sql');
  process.exit(0);
}`;
    await this.world.pushFiles(`page ${version}`, { 'apps/cli/src/project-command.ts': '', 'apps/cli/src/main.ts': migrate + pageCode(version) });
  }

  async mark(name: string): Promise<void> {
    await writeFile(join(this.world.folder, name), '');
  }

  async unmark(name: string): Promise<void> {
    await rm(join(this.world.folder, name), { force: true });
  }

  async isMarked(name: string): Promise<boolean> {
    return await access(join(this.world.folder, name)).then(() => true, () => false);
  }

  async log(name: string): Promise<string> {
    return await readFile(join(this.world.folder, name), 'utf8').catch(() => '');
  }

  on(args = this.usualArgs(), more: More = {}): Loop {
    return this.world.run(ON, this.settings(more), args, { PATH: this.programs, ...more.env });
  }

  off(args: string[] = [], more: More = {}): Loop {
    return this.world.run(OFF, this.settings(more), args, { PATH: this.programs, ...more.env });
  }

  usualArgs(): string[] {
    return [this.videos, '--branch', BRANCH, '--port', String(this.world.port)];
  }

  private settings(more: More): object {
    // Long, so that a busy computer does not turn a slow step into a failed test. No test waits
    // for one of these to pass unless it sets a shorter one itself.
    const limitMs = more.limitMs ?? PATIENT_MS;
    const database = { ...POSTGRES, address: this.databaseAddress };
    return {
      services: [{ ...LOCAL_SERVICES[0], address: this.address }, ...(this.hasDatabase ? [database] : [])],
      database: { service: database, url: LOCAL_DATABASE_URL, limitMs: more.migrateLimitMs ?? PATIENT_MS },
      objectsFolder: join(this.world.home, 'briefrender-objects'),
      platform: more.platform ?? 'linux',
      times: { lookEveryMs: 50, sayEveryMs: 300, dockerLimitMs: limitMs, answerLimitMs: limitMs },
      logPath: this.logPath,
      pageWaitMs: more.pageWaitMs ?? PATIENT_MS,
      servicesWaitMs: more.servicesWaitMs ?? PATIENT_MS,
      endWaitMs: more.endWaitMs ?? PATIENT_MS,
      startLimitMs: more.startLimitMs ?? PATIENT_MS,
    };
  }

  async readLog(): Promise<string> {
    return await readFile(this.logPath, 'utf8').catch(() => '');
  }

  loopProcess(): number {
    const loop = lookAtLoop(this.stateFolder);
    assert.ok(loop.isOn && loop.status !== null, 'no loop runs');
    return loop.status.processId;
  }

  // Leaves nothing behind when a test ends early.
  private async endLoop(): Promise<void> {
    const asked = await access(this.stateFolder).then(() => askLoopToEnd(this.stateFolder), () => null);
    if (asked?.isOn && asked.status !== null) {
      const { processId } = asked.status;
      await until('the loop has ended', () => !isRunning(processId));
    }
  }
}

const PATIENT_MS = 60_000;

interface More {
  platform?: string;
  limitMs?: number;
  pageWaitMs?: number;
  servicesWaitMs?: number;
  endWaitMs?: number;
  startLimitMs?: number;
  migrateLimitMs?: number;
  env?: NodeJS.ProcessEnv;
}

async function makeLocalWorld(t: TestContext, options: Options = {}): Promise<LocalWorld> {
  const local = new LocalWorld(await makeWorld(t));
  await local.build(t, options);
  return local;
}

after(removeTemplate);

describe('npm run on and npm run off', { concurrency: 6, timeout: 180_000 }, () => {
  test('on returns while everything runs; off, another process, ends it and keeps the data', async (t) => {
    const local = await makeLocalWorld(t);
    await local.mark('langfuse-answers');
    const on = local.on(undefined, { env: { ANTHROPIC_API_KEY: 'k', POSTGRES_PASSWORD: 'other', COMPOSE_FILE: '/x' } });
    assert.equal(await on.ended, 0, on.output);
    const page = await local.world.pageIs('v1');
    for (const line of [`The page is on: http://127.0.0.1:${local.world.port}/`, `Langfuse is on: ${local.address}`, 'Sign in as owner@example.com', 'The password it was set up with is on the clipboard.', 'npm run off', 'tail -f ~/briefrender.log']) {
      assert.ok(on.output.includes(line), `${line} is not in\n${on.output}`);
    }

    const compose = `compose --project-directory ${local.serviceFolder}`;
    assert.ok((await local.log('docker.log')).includes(`${compose} up -d\n`));
    assert.equal(await local.log('docker-folder'), `${local.serviceFolder}\n`);
    const environment = await local.log('docker-environment');
    assert.match(environment, /^PATH=/m);
    assert.doesNotMatch(environment, /^(ANTHROPIC_API_KEY|POSTGRES_PASSWORD|COMPOSE_FILE)=/m);
    assert.equal((await stat(local.logPath)).mode & 0o777, 0o600);

    const loopProcess = local.loopProcess();
    const off = local.off();
    assert.equal(await off.ended, 0, off.output);
    assert.match(off.output, /The page has ended.*\n.*\nLangfuse is stopped\. Its data is kept\.\nDocker itself is still open\.\n$/);
    assert.equal(isRunning(page.pid), false);
    await until('the loop has ended', () => !isRunning(loopProcess));
    const calls = (await local.log('docker.log')).trim().split('\n').filter((line) => line.startsWith('compose'));
    assert.deepEqual(calls, [`${compose} up -d`, `${compose} stop`]);
  });

  test('the password is on the clipboard and nowhere else', async (t) => {
    const local = await makeLocalWorld(t);
    await local.mark('langfuse-answers');
    const on = local.on();
    assert.equal(await on.ended, 0, on.output);
    const again = local.on([]);
    assert.equal(await again.ended, 0, again.output);
    await local.off().ended;

    assert.equal(await local.log('clipboard'), PASSWORD);
    assert.equal(await local.log('pbcopy.log'), 'called with: \ncalled with: \n');
    assert.ok(!`${on.output}${again.output}`.includes('TOP-SECRET'));
    // Everything any of the programs has written, except the two places it belongs in.
    const folders = [local.world.folder, local.world.home, local.stateFolder];
    for (const folder of folders) {
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        if (!entry.isFile() || entry.name === 'clipboard') continue;
        assert.ok(!(await readFile(join(folder, entry.name), 'utf8')).includes('TOP-SECRET'), entry.name);
      }
    }
  });

  test('without pbcopy says where the password is', async (t) => {
    const local = await makeLocalWorld(t, { mac: false });
    await local.mark('langfuse-answers');
    const on = local.on();
    assert.equal(await on.ended, 0, on.output);
    assert.equal(on.count('The password it was set up with is LANGFUSE_INIT_USER_PASSWORD in infra/langfuse/.env.'), 1);
    assert.equal(on.count('TOP-SECRET'), 0);
  });

  test('the loop survives the end of the command and of its terminal', async (t) => {
    const local = await makeLocalWorld(t);
    await writeFile(join(local.world.folder, 'install-hangs'), '');
    const on = local.on();
    await on.says('Installing packages');
    const loopProcess = local.loopProcess();
    // A session of its own has the process as its leader, so no terminal can reach it.
    const { stdout: group } = await run('ps', ['-o', 'pgid=', '-p', String(loopProcess)]);
    assert.equal(Number(group), loopProcess);
    assert.equal(await on.stop('SIGHUP'), 0);
    assert.equal(on.count('The page goes on in the background.'), 1);
    assert.equal(isRunning(loopProcess), true);
    await local.off().ended;
    await until('the loop has ended', () => !isRunning(loopProcess));

    await rm(join(local.world.folder, 'install-hangs'));
    await local.mark('langfuse-answers');
    assert.equal(await local.on().ended, 0);
    await local.world.pushPage('v2');
    await local.world.pageIs('v2');
    assert.match(await local.readLog(), /Running .* "page v2"/);
    assert.match(await readFile(`${local.logPath}.1`, 'utf8'), /Installing packages/);
  });

  test('on a second time says so, changes nothing, and tries Langfuse again', async (t) => {
    const local = await makeLocalWorld(t);
    await local.mark('up-fails');
    const first = local.on();
    assert.equal(await first.ended, 0, first.output);
    const page = await local.world.pageIs('v1');
    assert.equal(first.count('TOP-SECRET'), 0);
    assert.equal(await local.log('clipboard'), '');
    assert.ok(first.output.split('The page is on')[1]?.includes('Docker could not start Langfuse; the page works without it.'));

    await rm(join(local.world.folder, 'up-fails'));
    await local.mark('langfuse-answers');
    const second = local.on(['--port', '5000']);
    assert.equal(await second.ended, 0, second.output);
    for (const line of ['It is already on, in the background.', 'It stays as it was started.', `The page is on: http://127.0.0.1:${local.world.port}/`, 'Langfuse is on']) {
      assert.equal(second.count(line), 1, second.output);
    }
    assert.ok(second.output.split('The page is on')[1]?.includes('on the clipboard'), second.output);
    assert.equal((await local.world.page())?.pid, page.pid);
  });

  test('a try in another window is recognised by on, and ended by off', async (t) => {
    const local = await makeLocalWorld(t);
    await local.mark('langfuse-answers');
    const loop = local.world.start();
    await local.world.pageIs('v1');
    const on = local.on([]);
    assert.equal(await on.ended, 0, on.output);
    assert.equal(on.count('The page is already on. npm run try started it.'), 1);
    assert.equal(on.count('Langfuse is on'), 1);
    const off = local.off();
    assert.equal(await off.ended, 0, off.output);
    assert.equal(off.count('The page that npm run try started has ended.'), 1);
    assert.equal(await loop.ended, 143);
    assert.match(loop.output, /^Stopped: another command asked it to end/m);
  });

  test('off with nothing on is fine, and does not open Docker', async (t) => {
    const local = await makeLocalWorld(t, { running: false });
    for (const _ of [1, 2]) {
      const off = local.off([], { platform: 'darwin' });
      assert.equal(await off.ended, 0, off.output);
      assert.match(off.output, /^The page was not on\.\nDocker is not running/);
    }
    assert.equal(await local.log('open.log'), '');
    await assert.rejects(access(local.world.trying));

    await rm(join(local.serviceFolder, '.env'));
    await local.mark('docker-runs');
    const never = local.off();
    assert.equal(await never.ended, 0, never.output);
    assert.match(never.output, /infra\/langfuse\/\.env is missing/);
  });

  test('off does not end a stranger that has the process id of a loop that crashed', async (t) => {
    const local = await makeLocalWorld(t);
    const loop = local.world.start();
    const page = await local.world.pageIs('v1');
    loop.child.kill('SIGKILL');
    await loop.ended;
    process.kill(page.pid, 'SIGKILL');
    const stranger = spawn('sleep', ['60']);
    t.after(() => stranger.kill());
    const statusPath = join(local.stateFolder, 'loop.json');
    const status = JSON.parse(await readFile(statusPath, 'utf8'));
    await writeFile(statusPath, JSON.stringify({ ...status, processId: stranger.pid }));

    const off = local.off();
    assert.equal(await off.ended, 0, off.output);
    assert.match(off.output, /^The page was not on\./);
    assert.equal(stranger.signalCode, null);
    assert.equal(isRunning(stranger.pid as number), true);
    await local.mark('langfuse-answers');
    assert.equal(await local.on().ended, 0);
  });

  test('a loop of an older version, which wrote nothing down, is left alone', async (t) => {
    const local = await makeLocalWorld(t);
    await mkdir(local.stateFolder);
    const older = new DatabaseSync(join(local.stateFolder, 'lock'));
    t.after(() => older.close());
    older.exec('BEGIN EXCLUSIVE');
    const on = local.on();
    assert.equal(await on.ended, 1, on.output);
    assert.match(on.output, /^Stopped: a page is on that an older version/m);
    const off = local.off();
    assert.equal(await off.ended, 1, off.output);
    assert.match(off.output, /^The page is still on\. .*older version/);
    assert.match(off.output, /The page is still on; the command above ends it\.\n$/);
  });

  test('the command that both print ends a loop of the first published version', async (t) => {
    // A shallow clone, as in CI, does not have that commit; some computers have no lsof.
    const older = await run('git', ['archive', FIRST_PUBLISHED, 'package.json', 'infra', 'packages/contracts'], { cwd: REPOSITORY, encoding: 'buffer', maxBuffer: 100_000_000 }).catch(() => null);
    const lsof = await run('sh', ['-c', 'command -v lsof']).catch(() => null);
    if (older === null || lsof === null) {
      t.skip('needs the commit and lsof');
      return;
    }
    const local = await makeLocalWorld(t);
    await local.mark('langfuse-answers');
    const code = join(local.world.folder, 'older code');
    await mkdir(code);
    await writeFile(join(code, 'older.tar'), older.stdout);
    await run('tar', ['-xf', 'older.tar'], { cwd: code });

    for (const command of ['on', 'off'] as const) {
      const loop = local.world.run(join(code, 'infra/try-loop/testing/try-local.ts'), {}, [local.world.jobFolder, ...local.usualArgs().slice(1)]);
      const page = await local.world.pageIs('v1');
      const refused = command === 'on' ? local.on() : local.off();
      assert.equal(await refused.ended, 1, refused.output);
      assert.equal(isRunning(page.pid), true);
      const typed = /^ {2}(kill .*)$/m.exec(refused.output)?.[1];
      assert.ok(typed !== undefined, refused.output);
      await run('sh', ['-c', typed]);
      await loop.ended;
      assert.equal(isRunning(page.pid), false);
    }
    assert.equal(await local.on().ended, 0);
  });

  test('says how the page is at the end, not how it was before the wait for Langfuse', async (t) => {
    const local = await makeLocalWorld(t);
    const endsSoon = `${pageCode('short')}\nsetTimeout(() => process.exit(4), 400);`;
    await local.world.pushFiles('short', { 'apps/cli/src/main.ts': endsSoon });
    const died = local.on();
    await died.says('The page has ended by itself');
    await local.mark('langfuse-answers');
    assert.equal(await died.ended, 1, died.output);
    assert.equal(died.count('The page is on:'), 0, died.output);
    assert.equal(died.count('The page is NOT running.'), 1);
    await local.off().ended;

    await local.unmark('langfuse-answers');
    const startsLate = pageCode('late').replace('server.listen(', 'await new Promise((resolve) => setTimeout(resolve, 1_500));\nserver.listen(');
    await local.world.pushFiles('late', { 'apps/cli/src/main.ts': startsLate });
    // The wait for the page is over long before it has started.
    const late = local.on(undefined, { pageWaitMs: 1 });
    await late.says('Running ');
    await local.mark('langfuse-answers');
    assert.equal(await late.ended, 0, late.output);
    assert.equal(late.count('The page is on:'), 1, late.output);
    await local.off().ended;

    await local.unmark('langfuse-answers');
    const ended = local.on();
    await ended.says('Waiting a little for Langfuse');
    await local.off().ended;
    assert.equal(await ended.ended, 1, ended.output);
    assert.equal(ended.count('The page is on:'), 0);
    assert.match(ended.output, /^Stopped: the page has just ended/m);
  });

  test('the password is copied as soon as Docker has accepted the start', async (t) => {
    const local = await makeLocalWorld(t);
    const on = local.on(undefined, { limitMs: 4_000 });
    await on.says('on the clipboard');
    assert.equal(on.child.exitCode, null);
    assert.equal(await local.log('clipboard'), PASSWORD);
    assert.equal(await on.ended, 0, on.output);
    assert.match(on.output, /Langfuse was started but does not answer yet.*\n.*on the clipboard/);
    assert.equal(await local.log('pbcopy.log'), 'called with: \n');
  });

  test('the password is copied too when Docker reports a fault but Langfuse answers', async (t) => {
    const local = await makeLocalWorld(t);
    await local.mark('up-fails');
    await local.mark('langfuse-answers');
    const on = local.on();
    assert.equal(await on.ended, 0, on.output);
    assert.match(on.output, /Docker could not start Langfuse.*\n.*may be a Langfuse that runs already.*\n.*on the clipboard/);
    assert.equal(await local.log('clipboard'), PASSWORD);
  });

  test('on a second time does not wait for ever for a Docker that is stuck', async (t) => {
    const local = await makeLocalWorld(t);
    await local.mark('up-fails');
    assert.equal(await local.on().ended, 0);
    await rm(join(local.world.folder, 'up-fails'));
    await local.mark('up-hangs');
    const again = local.on([], { startLimitMs: 500 });
    assert.equal(await again.ended, 0, again.output);
    assert.ok(again.count('Docker has not finished starting Langfuse') > 0, again.output);
    const processId = Number((await local.log('up-process')).trim());
    await until('docker has ended', () => !isRunning(processId));
  });

  test('off waits for work that has begun, and says so', async (t) => {
    const local = await makeLocalWorld(t);
    await local.mark('langfuse-answers');
    // Ends only when the test lets it.
    const mayEnd = JSON.stringify(join(local.world.folder, 'may-end'));
    const ending = `() => setInterval(() => { if (existsSync(${mayEnd})) process.exit(0); }, 50)`;
    const slowPage = `import { existsSync } from 'node:fs';${pageCode('slow').replace('() => process.exit(0)', ending)}`;
    await local.world.pushFiles('slow', { 'apps/cli/src/main.ts': slowPage });
    assert.equal(await local.on().ended, 0);
    const page = await local.world.pageIs('slow');

    const impatient = local.off([], { endWaitMs: 300 });
    assert.equal(await impatient.ended, 1, impatient.output);
    assert.match(impatient.output, /^The page is still ending\. .*tail -f/);
    const meanwhile = local.on();
    assert.equal(await meanwhile.ended, 1, meanwhile.output);
    assert.match(meanwhile.output, /^Stopped: the page is just ending/m);
    const off = local.off();
    await off.says('The page is finishing work that has begun.');
    await local.mark('may-end');
    assert.equal(await off.ended, 0, off.output);
    assert.equal(isRunning(page.pid), false);
  });

  test('a page that fails is said, and the next push is still picked up', async (t) => {
    const local = await makeLocalWorld(t);
    await local.mark('langfuse-answers');
    await local.world.pushFiles('broken', { 'apps/cli/src/main.ts': 'console.error("the fault"); process.exit(1);' });
    const on = local.on();
    assert.equal(await on.ended, 1, on.output);
    assert.match(on.output, /the fault[^]*The page is NOT running\. .*briefrender\.log/);
    assert.equal(on.count('Langfuse is on'), 1);
    await local.world.pushPage('v3');
    await local.world.pageIs('v3');
  });

  test('a start that takes long gives the prompt back', async (t) => {
    const local = await makeLocalWorld(t);
    await local.mark('up-hangs');
    await writeFile(join(local.world.folder, 'install-hangs'), '');
    const on = local.on(undefined, { pageWaitMs: 1_500, servicesWaitMs: 2_000 });
    assert.equal(await on.ended, 0, on.output);
    assert.match(on.output, /The page is still starting; .*tail -f/);
    assert.equal(on.count('Langfuse is still starting; it will be at'), 1);

    // Docker's download does not go on after `off`.
    const processId = Number(await until('docker', async () => (await local.log('up-process')).trim()));
    assert.equal(await local.off().ended, 0);
    await until('docker has ended', () => !isRunning(processId));
  });

  test('says why nothing was turned on', async (t) => {
    const local = await makeLocalWorld(t);
    const port = new URL(local.address).port;
    const taken = local.on([local.videos, '--branch', BRANCH, '--port', port]);
    assert.equal(await taken.ended, 1, taken.output);
    assert.match(taken.output, new RegExp(`Stopped: port ${port} is in use`));
    assert.match(taken.output, /Stopped: nothing was turned on/);

    const oneVideo = local.on([local.world.jobFolder]);
    assert.equal(await oneVideo.ended, 1, oneVideo.output);
    assert.match(oneVideo.output, /is a single video\. .*npm run on -- '.*my videos'\n$/);
    const nowhere = local.on([join(local.videos, 'nowhere')]);
    assert.equal(await nowhere.ended, 1, nowhere.output);
    assert.match(nowhere.output, /^Stopped: there is no folder/);
    assert.equal(await local.log('docker.log'), '');
    assert.deepEqual(lookAtLoop(local.stateFolder), { isOn: false });
  });

  test('without the .env file says how to make it, leaves Docker alone, and runs the page', async (t) => {
    const local = await makeLocalWorld(t, { envFile: false });
    const on = local.on();
    assert.equal(await on.ended, 0, on.output);
    await local.world.pageIs('v1');
    assert.ok(on.output.includes('Langfuse is not started: infra/langfuse/.env is missing. If you set up Langfuse before in another folder, copy infra/langfuse/.env and infra/langfuse/.env.cli from there. Only if you never did, make new ones: node infra/langfuse/make-env.ts'));
    await assert.rejects(access(join(local.serviceFolder, '.env')));
    assert.equal(await local.log('docker.log'), '');
    assert.equal(on.count('clipboard'), 0);
  });

  test('without Docker the page runs', async (t) => {
    const local = await makeLocalWorld(t, { installed: false });
    const on = local.on();
    assert.equal(await on.ended, 0, on.output);
    await local.world.pageIs('v1');
    assert.ok(on.count('Docker is not installed') > 0);
  });

  test('on a Mac opens Docker and waits for it, while the page runs already', async (t) => {
    const local = await makeLocalWorld(t, { running: false });
    await local.mark('open-does-nothing');
    await local.mark('langfuse-answers');
    const on = local.on(undefined, { platform: 'darwin' });
    await on.says('Docker is not running, so it is being opened');
    await local.world.pageIs('v1');
    await on.says('Still waiting for Docker');
    assert.equal(await local.log('open.log'), '-a Docker\n');
    await local.mark('docker-runs');
    assert.equal(await on.ended, 0, on.output);
    assert.equal(on.count('Langfuse is on'), 1);
  });

  test('gives up on a Docker that does not get ready; elsewhere says how to start it', async (t) => {
    const local = await makeLocalWorld(t, { running: false });
    await local.mark('open-does-nothing');
    const mac = local.on(undefined, { platform: 'darwin', limitMs: 200 });
    assert.equal(await mac.ended, 0, mac.output);
    assert.ok(mac.count('Docker is still not ready') > 0);
    await local.world.pageIs('v1');
    await rm(join(local.world.folder, 'open.log'));

    const linux = local.on();
    assert.equal(await linux.ended, 0, linux.output);
    assert.ok(linux.count('sudo systemctl start docker') > 0);
    assert.equal(await local.log('open.log'), '');
    assert.doesNotMatch(await local.log('docker.log'), /compose/);
  });

  test('says how to look when Langfuse does not answer in time', async (t) => {
    const local = await makeLocalWorld(t);
    const on = local.on(undefined, { limitMs: 200 });
    assert.equal(await on.ended, 0, on.output);
    assert.ok(on.count('docker compose --project-directory infra/langfuse logs') > 0);
  });

  test('off says when Docker could not stop a service, without its output', async (t) => {
    const local = await makeLocalWorld(t);
    await local.mark('stop-fails');
    const off = local.off();
    assert.equal(await off.ended, 1, off.output);
    assert.match(off.output, /^Docker could not stop Langfuse/m);
    assert.equal(off.count('TOP-SECRET'), 0);
  });

  test('takes the video `first`, else the one changed last; the web app needs none', async (t) => {
    const local = await makeLocalWorld(t);
    await local.mark('langfuse-answers');
    const usual = join(local.world.home, 'briefrender-videos');
    const args = local.usualArgs().slice(1);

    const none = local.on(args);
    assert.equal(await none.ended, 1, none.output);
    assert.match(none.output, /npm run cli -- brief .* --out '?\/.*briefrender-videos\/first'?\n.*npm run cli -- plan .* --stand-in\n/);

    // The page follows by itself once there is a video.
    for (const [name, changedAt] of [['old', 1_000], ['new', 3_000], ['middle', 2_000]] as const) {
      const folder = join(usual, name);
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, 'deck.json'), '{}');
      await utimes(join(folder, 'deck.json'), changedAt, changedAt);
    }
    for (const [name, changedAt] of [['old', 1_000], ['new', 3_000], ['middle', 2_000]] as const) {
      await writeFile(join(usual, name, 'plan.json.part'), '{}');
      await utimes(join(usual, name, 'plan.json.part'), changedAt, changedAt);
    }
    // All three get their plan at the same moment, so that the loop cannot see only some.
    await run('sh', ['-c', 'mv old/plan.json.part old/plan.json; mv middle/plan.json.part middle/plan.json; mv new/plan.json.part new/plan.json'], { cwd: usual });
    await local.world.pageIs('v1');
    await local.off().ended;
    assert.equal(await local.on(args).ended, 0);
    assert.equal((await local.world.page())?.jobFolder, join(usual, 'new'));
    await local.off().ended;
    await local.world.makeVideo(join(usual, 'first'));
    assert.equal(await local.on(args).ended, 0);
    assert.equal((await local.world.page())?.jobFolder, join(usual, 'first'));

    // A push brings the web app, and another takes it away again.
    await local.world.pushFiles('page v2', { 'apps/cli/src/app-command.ts': '', 'apps/cli/src/main.ts': pageCode('v2') });
    const app = await local.world.pageIs('v2');
    assert.deepEqual([app.command, app.jobFolder], ['app', usual]);
    await local.off().ended;
    await rm(usual, { recursive: true });
    assert.equal(await local.on(args).ended, 0);
    // The app itself knows the usual folder, and explains how to make a first video.
    assert.deepEqual([(await local.world.page())?.command, (await local.world.page())?.jobFolder], ['app', null]);
  });

  test('starts and stops PostgreSQL too, and tells the page where it is', async (t) => {
    const local = await makeLocalWorld(t);
    await local.addDatabase(t);
    await local.mark('langfuse-answers');
    await local.mark('postgres-answers');
    await local.pushProjectVersion('v2');
    const on = local.on(undefined, { env: { BRIEFRENDER_DATABASE_URL: 'postgresql://elsewhere/mine' } });
    assert.equal(await on.ended, 0, on.output);
    assert.equal(on.count(`PostgreSQL is on: ${local.databaseAddress}\n`), 1, on.output);
    assert.equal(on.count('Langfuse is on'), 1);

    const environment = JSON.parse(await readFile(join(local.world.jobFolder, 'page-environment.json'), 'utf8'));
    assert.equal(environment.BRIEFRENDER_DATABASE_URL, LOCAL_DATABASE_URL);
    assert.equal(environment.BRIEFRENDER_OBJECTS_FOLDER, join(local.world.home, 'briefrender-objects'));
    assert.equal(await local.log('migrate.log'), `v2 migrate ${LOCAL_DATABASE_URL}\n`);

    const off = local.off();
    assert.equal(await off.ended, 0, off.output);
    assert.match(off.output, /^Langfuse is stopped\. Its data is kept\.$[^]*^PostgreSQL is stopped\. Its data is kept\.$/m);
    const compose = `compose --project-directory ${join(local.world.checkout, 'infra/postgres')}`;
    const calls = (await local.log('docker.log')).split('\n').filter((line) => line.startsWith(compose));
    assert.deepEqual(calls, [`${compose} up -d --wait`, `${compose} stop`]);
  });

  test('makes the tables once the database answers, once for each version, and tries again after a fault', async (t) => {
    const local = await makeLocalWorld(t);
    await local.addDatabase(t);
    await local.mark('langfuse-answers');
    await local.pushProjectVersion('v2');
    // The page runs before the database does.
    const on = local.on(undefined, { servicesWaitMs: 1 });
    assert.equal(await on.ended, 0, on.output);
    await local.world.pageIs('v2');
    assert.equal(await local.log('migrate.log'), '');
    await local.mark('starting-up');
    await local.mark('postgres-answers');
    const triesOf = async (version: string) => (await local.log('migrate.log')).split('\n').filter((line) => line.startsWith(version)).length;
    await until('two tries', async () => (await triesOf('v2')) >= 2);
    assert.doesNotMatch(await local.readLog(), /57P03/);
    await local.mark('migrate-fails');
    await local.unmark('starting-up');
    const logSays = (text: string) => until(text, async () => (await local.readLog()).includes(text));
    await logSays('could not be made to fit this version');
    const triesSoFar = await triesOf('v2');
    await until('another try', async () => (await triesOf('v2')) > triesSoFar);
    await local.unmark('migrate-fails');
    await logSays('The database has the tables that this version needs.');
    const log = await local.readLog();
    assert.equal(log.split('The tables are in the way.').length - 1, 1, log);

    await local.pushProjectVersion('v3');
    await local.world.pageIs('v3');
    // Done before the page starts, and not again in the rounds after it.
    assert.equal(await triesOf('v3'), 1);
    // A version that saves no projects is not asked.
    await local.world.commit('no projects', { 'apps/cli/src/main.ts': pageCode('v4') });
    await run('git', ['rm', '--quiet', 'apps/cli/src/project-command.ts'], { cwd: local.world.author });
    await local.world.pushFiles('page v4', { 'notes.txt': 'v4' });
    await local.world.pageIs('v4');
    assert.equal(await triesOf('v3'), 1);
    assert.doesNotMatch(await local.log('migrate.log'), /^v4/m);
  });

  test('without Docker the page runs, and a PostgreSQL that runs anyway is used', async (t) => {
    const local = await makeLocalWorld(t, { installed: false });
    await local.addDatabase(t);
    await local.mark('postgres-answers');
    await local.pushProjectVersion('v2');
    const on = local.on();
    assert.equal(await on.ended, 0, on.output);
    await local.world.pageIs('v2');
    assert.ok(on.count('PostgreSQL is not started. Docker is not installed') > 0, on.output);
    assert.equal(await local.log('migrate.log'), `v2 migrate ${LOCAL_DATABASE_URL}\n`);
  });

  test('a migration that is not in main yet does not touch the database', async (t) => {
    const local = await makeLocalWorld(t);
    await local.addDatabase(t);
    await local.mark('langfuse-answers');
    await local.mark('postgres-answers');
    await local.world.commit('a migration', { 'packages/server/migrations/0002_second.sql': 'SELECT 1;' });
    await local.pushProjectVersion('v2');
    const on = local.on();
    assert.equal(await on.ended, 0, on.output);
    await local.world.pageIs('v2');
    assert.equal(on.count('is not in main yet'), 1, on.output);
    assert.equal(await local.log('migrate.log'), '');

    // Merged now; the user's `git fetch` is enough, without a new version.
    await local.world.push('main');
    await run('git', ['fetch', '--quiet', local.world.github, '+main:refs/remotes/origin/main'], { cwd: local.world.checkout });
    await until('the migration', async () => (await local.log('migrate.log')) !== '');

    // The same file, changed after it was merged.
    await local.world.commit('an edit', { 'packages/server/migrations/0002_second.sql': 'SELECT 2;' });
    await local.pushProjectVersion('v3');
    await local.world.pageIs('v3');
    await until('the second message', async () => (await local.readLog()).split('is not in main yet').length > 2);
    assert.doesNotMatch(await local.log('migrate.log'), /^v3/m);
  });

  test('a migration that the user wrote or edited in trying does not touch the database', async (t) => {
    const local = await makeLocalWorld(t);
    await local.addDatabase(t);
    await local.mark('langfuse-answers');
    await local.pushProjectVersion('v2');
    assert.equal(await local.on(undefined, { servicesWaitMs: 1 }).ended, 0);
    await local.world.pageIs('v2');
    const migrations = join(local.world.trying, 'packages/server/migrations');
    const draft = join(migrations, '0002_draft.sql');
    const merged = join(migrations, '0001_first.sql');
    await writeFile(draft, 'SELECT 3;');
    await local.mark('postgres-answers');
    await until('the message', async () => (await local.readLog()).includes('is not in main yet'));
    await writeFile(merged, 'SELECT 4;');
    await rm(draft);
    // Several rounds of the loop.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    assert.equal(await local.log('migrate.log'), '');
    await writeFile(merged, 'SELECT 1;');
    await until('the migration', async () => (await local.log('migrate.log')) !== '');
  });

  test('a migration that hangs holds up neither the page nor off', async (t) => {
    const local = await makeLocalWorld(t);
    await local.addDatabase(t);
    await local.mark('langfuse-answers');
    await local.mark('postgres-answers');
    await local.mark('migrate-hangs');
    await local.pushProjectVersion('v2');
    const on = local.on(undefined, { migrateLimitMs: 1_000 });
    assert.equal(await on.ended, 0, on.output);
    await local.world.pageIs('v2');
    assert.equal(on.count('The command did not end within 1 seconds.'), 1, on.output);
    assert.equal(await local.off().ended, 0);

    const before = (await local.log('migrate.log')).length;
    const again = local.on();
    await until('the migration', async () => (await local.log('migrate.log')).length > before);
    assert.equal(await local.off().ended, 0);
    assert.equal(await again.ended, 1);
  });

  test('bad usage shows the usage line', async (t) => {
    const local = await makeLocalWorld(t);
    for (const args of [['a', 'b'], ['--force'], ['--port', '0']]) {
      const on = local.on(args);
      assert.equal(await on.ended, 2, on.output);
      assert.match(on.output, /^Usage: npm run on -- /m);
    }
    const off = local.off(['x']);
    assert.equal(await off.ended, 2, off.output);
    assert.match(off.output, /^Usage: npm run off$/m);
  });
});

test('the log starts again when it is large, and the earlier one is kept', async (t) => {
  const { world } = await makeLocalWorld(t);
  const path = join(world.home, 'some.log');
  await writeFile(path, 'from before', { mode: 0o644 });
  closeSync(openNewLog(path));
  assert.equal(await readFile(path, 'utf8'), '');
  assert.equal(await readFile(`${path}.1`, 'utf8'), 'from before');
  await writeFile(path, 'x'.repeat(100));
  keepLogSmall(path, 100);
  assert.equal((await stat(path)).size, 100);
  keepLogSmall(path, 99);
  assert.equal((await stat(path)).size, 0);
  assert.equal((await stat(`${path}.1`)).size, 100);
  for (const name of [path, `${path}.1`]) assert.equal((await stat(name)).mode & 0o777, 0o600);
});

test('reads one value of a .env file', () => {
  const text = '# A=no\nA=first\r\nAB=other\nA="a b"\nB=\n';
  assert.equal(readValue(text, 'A'), 'a b');
  assert.equal(readValue(text, 'B'), '');
  assert.equal(readValue(text, 'C'), '');
});

test('no variable of the shell can replace a value of the real compose file', async () => {
  for (const service of LOCAL_SERVICES) {
    const compose = await readFile(join(REPOSITORY, service.folder, 'docker-compose.yml'), 'utf8');
    const names = [...compose.matchAll(/\$\{(\w+)/g)].map((match) => match[1] as string);
    assert.equal(names.length > 0, service.secrets !== null);
    const shell = Object.fromEntries(names.map((name) => [name, 'from the shell']));
    assert.deepEqual(dockerEnvironment(shell), {});
  }
});

test('the real Langfuse entry fits its compose file', async () => {
  const [langfuse] = LOCAL_SERVICES;
  assert.ok(langfuse !== undefined && langfuse.secrets !== null);
  const compose = await readFile(join(REPOSITORY, langfuse.folder, 'docker-compose.yml'), 'utf8');
  for (const name of Object.values(langfuse.secrets.signIn)) assert.ok(compose.includes(`\${${name}`), name);
  assert.ok(compose.includes(`127.0.0.1:${new URL(langfuse.address).port}:`));
});

test('no container of a real service comes back after it was stopped', async () => {
  for (const { folder } of LOCAL_SERVICES) {
    const compose = await readFile(join(REPOSITORY, folder, 'docker-compose.yml'), 'utf8');
    const policies = [...compose.matchAll(/^ {4}restart: (.*)$/gm)].map((match) => match[1]);
    const images = [...compose.matchAll(/^ {4}image: /gm)];
    assert.deepEqual(policies, images.map(() => 'unless-stopped'), folder);
  }
});

test('the real PostgreSQL entry fits its compose file and the guide', async () => {
  const compose = await readFile(join(REPOSITORY, POSTGRES.folder, 'docker-compose.yml'), 'utf8');
  assert.ok(compose.includes(`- ${POSTGRES.address}:5432`));
  const guide = await readFile(join(REPOSITORY, 'docs/saved-projects.md'), 'utf8');
  assert.ok(guide.includes(`export BRIEFRENDER_DATABASE_URL=${LOCAL_DATABASE_URL}\n`));
});

test('an open port alone does not count as a PostgreSQL that answers', async (t) => {
  // What Docker does while the server in the container does not listen yet.
  const server = createSocketServer((socket) => socket.on('error', () => {}).end());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  assert.equal(await answers({ address: `127.0.0.1:${port}`, speaks: 'postgresql' }, new AbortController().signal), false);
});

test('a loop that ends just before it is asked to is no error', async (t) => {
  const { stateFolder } = await makeLocalWorld(t);
  await mkdir(stateFolder);
  const ended = spawn('true');
  await new Promise((resolve) => ended.on('close', resolve));
  const status = { processId: ended.pid as number, isInBackground: true, page: 'running', port: 1, services: [] } as const;
  const lock = takeLoopLock(stateFolder, { ...status, services: [] });
  assert.doesNotThrow(() => askLoopToEnd(stateFolder));
  lock?.release();
});
