// A throwaway PostgreSQL for the tests: made in a new folder, reached only through a socket in
// that folder, and removed afterwards. The machine's own databases are never touched.
import { execFile } from 'node:child_process';
import { access, appendFile, chown, constants, mkdtemp, readFile, rm } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

const NEEDED_PROGRAMS = ['initdb', 'pg_ctl', 'postgres', 'psql', 'createdb', 'dropdb'];
const INSTALL_ADVICE = 'install PostgreSQL 16 (Homebrew: postgresql@16, Debian and Ubuntu: postgresql-16) or set BRIEFRENDER_PG_BIN to the folder that holds them.';
// Homebrew does not put a versioned PostgreSQL on the PATH, and neither does Debian.
const COMMON_FOLDERS = [
  '/opt/homebrew/opt/postgresql@16/bin',
  '/usr/local/opt/postgresql@16/bin',
  '/Applications/Postgres.app/Contents/Versions/16/bin',
  '/usr/lib/postgresql/16/bin',
];

export interface TestCluster {
  url: string;
  // The folder of the PostgreSQL programs that run this cluster.
  programs: string;
  stop(): Promise<void>;
}

interface SystemUser {
  uid: number;
  gid: number;
}

// Looks in BRIEFRENDER_PG_BIN, then where pg_config points, then on the PATH, then in the usual
// places. A setting that is wrong is reported, not passed over: the person chose that folder.
export async function findPostgresPrograms(
  env: NodeJS.ProcessEnv,
  commonFolders: readonly string[] = COMMON_FOLDERS,
): Promise<{ folder: string } | { problem: string }> {
  const chosenFolder = env.BRIEFRENDER_PG_BIN;
  if (chosenFolder) {
    const isComplete = await holdsNeededPrograms(chosenFolder);
    return isComplete ? { folder: chosenFolder } : { problem: `BRIEFRENDER_PG_BIN names a folder without the PostgreSQL server programs; ${INSTALL_ADVICE}` };
  }
  const pathFolders = (env.PATH ?? '').split(delimiter).filter((folder) => folder !== '');
  for (const folder of [...(await pgConfigFolder(env)), ...pathFolders, ...commonFolders]) {
    if (await holdsNeededPrograms(folder)) {
      return { folder };
    }
  }
  return { problem: `The database tests need the PostgreSQL server programs; ${INSTALL_ADVICE}` };
}

async function pgConfigFolder(env: NodeJS.ProcessEnv): Promise<string[]> {
  try {
    const { stdout } = await run('pg_config', ['--bindir'], { env });
    return [stdout.trim()];
  } catch {
    return []; // Not installed: the next places are tried.
  }
}

async function holdsNeededPrograms(folder: string): Promise<boolean> {
  try {
    await Promise.all(NEEDED_PROGRAMS.map((program) => access(join(folder, program), constants.X_OK)));
    return true;
  } catch {
    return false;
  }
}

// PG* settings (PGHOST, PGSERVICE, PGOPTIONS ...) could send a test to a real database.
export function withoutPostgresSettings(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('PG')));
}

export async function startTestCluster(programs: string): Promise<TestCluster> {
  const serverUser = await userForServer();
  // A short fixed path on purpose, and not the system's temporary folder: a socket path may have
  // only about 100 characters, and macOS's own temporary folder uses up half of that.
  // mkdtemp makes the folder with mode 0700, which matters: the cluster trusts every connection.
  const folder = await mkdtemp('/tmp/briefrender-pg-');
  const dataFolder = join(folder, 'data');
  const logPath = join(folder, 'server.log');
  const options = { cwd: folder, env: withoutPostgresSettings(process.env), ...serverUser };
  const stop = async (): Promise<void> => {
    try {
      await run(join(programs, 'pg_ctl'), ['stop', '-D', dataFolder, '-m', 'immediate', '-w'], options);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  };
  try {
    if (serverUser !== null) {
      await chown(folder, serverUser.uid, serverUser.gid);
    }
    const initArguments = ['-D', dataFolder, '--encoding=UTF8', '--locale=C', '--auth=trust', '--username=briefrender_test', '--no-sync'];
    await run(join(programs, 'initdb'), initArguments, options);
    // Socket only, no network port. fsync off is faster and safe only because the data is thrown away.
    const settings = `listen_addresses = ''\nunix_socket_directories = '${folder}'\nport = 5432\nfsync = off\n`;
    await appendFile(join(dataFolder, 'postgresql.conf'), settings);
    await run(join(programs, 'pg_ctl'), ['start', '-D', dataFolder, '-l', logPath, '-w'], options);
  } catch (error) {
    const serverLog = await readFile(logPath, 'utf8').catch(() => '');
    await stop().catch(() => {}); // Usually nothing is running yet; the folder is removed either way.
    throw new Error(`The throwaway PostgreSQL could not be started: ${String(error)}\n${serverLog}`);
  }
  return { url: `postgresql://briefrender_test@/postgres?host=${folder}`, programs, stop };
}

// PostgreSQL refuses to run as root, so root starts it as the `postgres` user instead.
async function userForServer(): Promise<SystemUser | null> {
  if (process.getuid?.() !== 0) {
    return null;
  }
  try {
    const uid = await run('id', ['-u', 'postgres']);
    const gid = await run('id', ['-g', 'postgres']);
    return { uid: Number(uid.stdout), gid: Number(gid.stdout) };
  } catch {
    throw new Error('PostgreSQL cannot run as root and there is no `postgres` user to run it as; run the tests as an ordinary user.');
  }
}
