// Gives the local database the tables that the tried version needs. The version's own command does
// it, so a merged change that brings a new table works without anything to type.
//
// The user's saved projects are in this database, and it refuses every version whose migrations
// differ from those it was given. So only migrations that are in main are applied: one that is
// still changed in review would lock the user out of the projects.
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { printableLine } from '../../packages/contracts/src/printable-text.ts';
import { pageEnvironment } from '../try-loop/environment.ts';
import { MAIN_REFS } from '../try-loop/followed-branches.ts';
import { runGit } from '../try-loop/git.ts';
import { Retry } from '../try-loop/retry.ts';
import { runProgram } from '../try-loop/run-program.ts';
import type { InstalledVersion } from '../try-loop/try-loop.ts';
import { answers } from './answers.ts';
import type { LocalService } from './services.ts';

export interface DatabaseSettings {
  service: LocalService;
  url: string;
  limitMs: number;
}

// A version without this file saves no projects.
const PROJECT_COMMAND = 'apps/cli/src/project-command.ts';
const MIGRATE = ['--disable-warning=ExperimentalWarning', 'apps/cli/src/main.ts', 'project', 'migrate'];
const MIGRATIONS = 'packages/server/migrations/';
// PostgreSQL's "the database system is starting up". It says so for a while after a hard stop.
const STARTING_UP = '57P03';
const MAX_SHOWN_LINES = 5;

export class DatabaseTables {
  private readonly settings: DatabaseSettings;
  // The commit that `retry` and `lastProblem` are about, and whether its tables are there.
  private commit = '';
  private isDone = false;
  private lastProblem = '';
  private readonly retry = new Retry();

  constructor(settings: DatabaseSettings) {
    this.settings = settings;
  }

  // Does nothing while the database does not answer. The loop calls it again in each round.
  async prepare({ folder, commit }: InstalledVersion, say: (line: string) => void, stop: AbortSignal): Promise<void> {
    if (commit !== this.commit) {
      this.commit = commit;
      this.isDone = !(await savesProjects(folder));
      this.lastProblem = '';
      this.retry.clear();
    }
    const { service, url, limitMs } = this.settings;
    if (this.isDone || !this.retry.isDue() || !(await answers(service, stop))) {
      return;
    }
    if (!(await hasOnlyMergedMigrations(folder, commit))) {
      this.report(UNMERGED, say);
      return;
    }

    // Each migration is applied whole or not at all, so cutting the command off harms nothing.
    const limit = AbortSignal.timeout(limitMs);
    const result = await runProgram(process.execPath, MIGRATE, {
      cwd: folder,
      env: { ...pageEnvironment(process.env), BRIEFRENDER_DATABASE_URL: url },
      isKillable: true,
      stop: AbortSignal.any([stop, limit]),
    });
    if (stop.aborted || result.stderr.includes(STARTING_UP)) {
      return;
    }
    if (result.exitCode === 0) {
      this.isDone = true;
      if (this.lastProblem !== '' || result.stdout.includes('Applied ')) {
        say('The database has the tables that this version needs.');
      }
      return;
    }
    this.retry.noteFailure();
    const lines = result.stderr.split('\n').filter((line) => line.trim() !== '').slice(0, MAX_SHOWN_LINES);
    const reason = limit.aborted ? [`The command did not end within ${limitMs / 1000} seconds.`] : lines;
    this.report([FAILED, ...reason.map((line) => `  ${printableLine(line, { maxLength: 300 })}`)], say);
  }

  // Says each problem once, however often it is tried.
  private report(lines: string[], say: (line: string) => void): void {
    const problem = lines.join('\n');
    if (problem !== this.lastProblem) {
      this.lastProblem = problem;
      lines.forEach(say);
    }
  }
}

const UNMERGED = [
  'This version changes the database in a way that is not in main yet. So your database is left as it is, and saved projects may not work in this version.',
  'If the change was merged and you follow a branch other than main, type git fetch in your own folder, not in trying.',
];
const FAILED =
  'The tables of the database could not be made to fit this version, so saved projects may not work. It is tried again less and less often; npm run off and then npm run on tries at once. The reason:';

// True when each migration of the version is in main too, with the same content.
async function hasOnlyMergedMigrations(folder: string, commit: string): Promise<boolean> {
  const wanted = await listMigrations(folder, commit);
  for (const ref of MAIN_REFS) {
    const merged = await listMigrations(folder, ref);
    if (wanted !== null && merged !== null) {
      return wanted.every((line) => merged.includes(line));
    }
  }
  return false;
}

// One line for each file, with its name and the hash of its content. Null when Git cannot say.
async function listMigrations(folder: string, commit: string): Promise<string[] | null> {
  const listed = await runGit(folder, ['ls-tree', '-r', commit, '--', MIGRATIONS]);
  return listed.exitCode === 0 ? listed.stdout.split('\n').filter((line) => line.endsWith('.sql')) : null;
}

async function savesProjects(folder: string): Promise<boolean> {
  const found = await stat(join(folder, PROJECT_COMMAND)).catch(() => null);
  return found !== null && found.isFile();
}
