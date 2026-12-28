// What the tests of the loop share: a "GitHub" that is a bare repository in a temporary folder,
// a user's clone of it, a small page in place of the script editor, and the real command as a
// process of its own.
import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const TRY_LOCAL = fileURLToPath(new URL('./try-local.ts', import.meta.url));
const PATIENCE_MS = 60_000;
export const BRANCH = 'claude/fixes';

const run = promisify(execFile);
const GIT_IDENTITY = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' };

// Each command happens a minute after the one before, so that no two commits have the same date.
let clock = 1_700_000_000;

export async function git(folder: string, ...args: string[]): Promise<string> {
  clock += 60;
  const env = { GIT_COMMITTER_DATE: `@${clock} +0000`, PATH: process.env.PATH, HOME: process.env.HOME, GIT_CONFIG_GLOBAL: '/dev/null', ...GIT_IDENTITY };
  const { stdout } = await run('git', args, { cwd: folder, env });
  return stdout.trimEnd();
}

// Answers with its version and process id, and writes down the environment it was given.
export function pageCode(version: string): string {
  return `
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
// "script <job folder> --port <n>", or "app [<videos folder>] --port <n>".
const [command, folder] = process.argv.slice(2);
const port = process.argv.at(-1);
const jobFolder = folder === '--port' ? null : folder;
if (jobFolder !== null) writeFileSync(join(jobFolder, 'page-environment.json'), JSON.stringify(process.env));
const server = createServer((request, response) => {
  if (request.url === '/crash') process.exit(3);
  response.setHeader('connection', 'close');
  response.end(JSON.stringify({ version: '${version}', pid: process.pid, command, jobFolder }));
});
process.on('SIGTERM', () => process.exit(0));
server.listen(Number(port), '127.0.0.1', () => console.log('page ${version} at http://127.0.0.1:' + port + '/'));
`;
}

// Stands in for npm: writes down each run, and fails while the job folder's parent has the file
// `install-fails`, and never ends while it has the file `install-hangs`.
function installCode(world: string): string {
  return `
const { appendFileSync, existsSync, mkdirSync, rmSync } = require('node:fs');
appendFileSync(${JSON.stringify(join(world, 'installs.log'))}, 'install\\n');
rmSync('node_modules', { recursive: true, force: true });
mkdirSync('node_modules');
if (existsSync(${JSON.stringify(join(world, 'install-fails'))})) process.exit(1);
if (existsSync(${JSON.stringify(join(world, 'install-hangs'))})) setInterval(() => {}, 1000);
`;
}

// Below the ports that Linux and macOS hand out by themselves (from 32768 and 49152). One of those
// could be given to another program between this look and the moment the page starts to listen.
const LOWEST_PORT = 20_000;
const PORT_COUNT = 12_000;

// A port stays free until its page starts, so a second test could be given it meanwhile, and one of
// the two pages would never start. Many worlds are made at once, so this does happen.
const portsGiven = new Set<number>();

async function freePort(): Promise<number> {
  while (true) {
    const port = LOWEST_PORT + randomInt(PORT_COUNT);
    if (portsGiven.has(port)) continue;
    portsGiven.add(port);
    if (await isFree(port)) return port;
  }
}

async function isFree(port: number): Promise<boolean> {
  const server = createServer();
  return await new Promise((resolve) => {
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

export async function until<T>(what: string, look: () => Promise<T | null | false> | T | null | false): Promise<T> {
  const giveUpAt = performance.now() + PATIENCE_MS;
  while (performance.now() < giveUpAt) {
    const found = await look();
    if (found !== null && found !== false) return found;
    await wait(20);
  }
  throw new Error(`waited in vain for: ${what}`);
}

export function isRunning(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch {
    return false;
  }
}

export class Loop {
  readonly child: ChildProcess;
  output = '';
  readonly ended: Promise<number | null>;

  constructor(child: ChildProcess) {
    this.child = child;
    const collect = (chunk: Buffer) => (this.output += chunk.toString('utf8'));
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);
    this.ended = new Promise((resolve) => child.on('close', resolve));
  }

  async says(text: string, times = 1): Promise<void> {
    await until(`${text} (${times}x) in\n${this.output}`, () => this.count(text) >= times).catch(() => {
      throw new Error(`The loop did not say "${text}" ${times} time(s). It said:\n${this.output}`);
    });
  }

  count(text: string): number {
    return this.output.split(text).length - 1;
  }

  async stop(signal: NodeJS.Signals = 'SIGINT'): Promise<number | null> {
    this.child.kill(signal);
    return await this.ended;
  }
}

interface PageAnswer {
  version: string;
  pid: number;
  command: string;
  jobFolder: string | null;
}

export class World {
  readonly folder: string;
  readonly github: string;
  // Where the pushes are made.
  readonly author: string;
  readonly checkout: string;
  readonly trying: string;
  readonly jobFolder: string;
  readonly home: string;
  port = 0;
  // For tests that start something the world does not know of.
  beforeRemove = async (): Promise<void> => {};
  private readonly loops: Loop[] = [];

  constructor(folder: string) {
    this.folder = folder;
    this.github = join(folder, 'github.git');
    this.author = join(folder, 'author');
    this.checkout = join(folder, 'user checkout');
    this.trying = join(this.checkout, 'trying');
    this.jobFolder = join(folder, 'my videos', 'first');
    this.home = join(folder, 'home');
  }

  async build(): Promise<void> {
    this.port = await freePort();
    await run('git', ['init', '--quiet', '--bare', this.github]);
    await run('git', ['init', '--quiet', '-b', 'main', this.author]);
    await this.commit('start', { '.gitignore': 'node_modules/\n/trying/\nignored.txt\n', 'notes.txt': 'as committed\n', 'package-lock.json': '{"lock":1}\n', 'packages/server/migrations/0001_first.sql': 'SELECT 1;', 'apps/cli/src/main.ts': pageCode('v1') });
    await git(this.author, 'push', '--quiet', this.github, 'main', `main:${BRANCH}`);
    await run('git', ['clone', '--quiet', '-b', 'main', this.github, this.checkout]);
    // The user is in the middle of something in their own checkout.
    await writeFile(join(this.checkout, 'notes.txt'), 'the user is writing here\n');
    await mkdir(this.home);
    await this.makeVideo(this.jobFolder);
  }

  async makeVideo(folder: string): Promise<void> {
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'deck.json'), '{}');
    await writeFile(join(folder, 'plan.json'), '{}');
  }

  async commit(subject: string, files: Record<string, string>): Promise<string> {
    for (const [name, text] of Object.entries(files)) {
      await mkdir(dirname(join(this.author, name)), { recursive: true });
      await writeFile(join(this.author, name), text);
      await git(this.author, 'add', '--', name);
    }
    await git(this.author, 'commit', '--quiet', '-m', subject);
    return await git(this.author, 'rev-parse', 'HEAD');
  }

  async push(branch = BRANCH): Promise<void> {
    await git(this.author, 'push', '--quiet', '--force', this.github, `HEAD:refs/heads/${branch}`);
  }

  async pushFiles(subject: string, files: Record<string, string>): Promise<string> {
    const commit = await this.commit(subject, files);
    await this.push();
    return commit;
  }

  async pushPage(version: string): Promise<string> {
    return await this.pushFiles(`page ${version}`, { 'apps/cli/src/main.ts': pageCode(version) });
  }

  start(args: string[] = ['--branch', BRANCH], env: NodeJS.ProcessEnv = {}): Loop {
    return this.run(TRY_LOCAL, {}, [this.jobFolder, '--port', String(this.port), ...args], env);
  }

  // Starts `entry`, a program that takes its settings as its first argument.
  run(entry: string, moreSettings: object, args: string[], env: NodeJS.ProcessEnv = {}): Loop {
    const settings = {
      checkoutRoot: this.checkout,
      address: this.github,
      intervalMs: 100,
      installCommand: { program: process.execPath, args: ['-e', installCode(this.folder)] },
      ...moreSettings,
    };
    const argv = ['--disable-warning=ExperimentalWarning', entry, JSON.stringify(settings), ...args];
    const child = spawn(process.execPath, argv, { env: { ...process.env, HOME: this.home, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    const loop = new Loop(child);
    this.loops.push(loop);
    return loop;
  }

  async page(): Promise<PageAnswer | null> {
    try {
      const response = await fetch(`http://127.0.0.1:${this.port}/`);
      return (await response.json()) as PageAnswer;
    } catch {
      return null;
    }
  }

  async pageIs(version: string): Promise<PageAnswer> {
    return await until(`page ${version}; the loop said:\n${this.loops.at(-1)?.output}`, async () => {
      const page = await this.page();
      return page?.version === version ? page : null;
    });
  }

  async installCount(): Promise<number> {
    const log = await readFile(join(this.folder, 'installs.log'), 'utf8').catch(() => '');
    return log.split('\n').length - 1;
  }

  async remove(): Promise<void> {
    await this.beforeRemove();
    for (const loop of this.loops) {
      if (loop.child.exitCode === null && loop.child.signalCode === null) {
        // A page that does not end would hold up the tests; a Ctrl-C after the first signal ends it.
        const force = setTimeout(() => loop.child.kill('SIGINT'), 5_000);
        await loop.stop('SIGTERM');
        clearTimeout(force);
      }
    }
    await rm(this.folder, { recursive: true, force: true });
  }
}

// Built once and copied, because building takes several Git commands.
let template: Promise<World> | null = null;

async function buildTemplate(): Promise<World> {
  const world = new World(await realpath(await mkdtemp(join(tmpdir(), 'briefrender try '))));
  await world.build();
  return world;
}

export async function makeWorld(t: TestContext): Promise<World> {
  template ??= buildTemplate();
  const { folder: templateFolder } = await template;
  const world = new World(await realpath(await mkdtemp(join(tmpdir(), 'briefrender try '))));
  await cp(templateFolder, world.folder, { recursive: true });
  world.port = await freePort();
  t.after(() => world.remove());
  return world;
}

export async function removeTemplate(): Promise<void> {
  await (await template)?.remove();
}
