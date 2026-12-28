// Gives the local database the tables that the tried version needs. The version's own command does
// it, so a push that brings a new table works without anything to type.
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { printableLine } from '../../packages/contracts/src/printable-text.ts';
import { pageEnvironment } from '../try-loop/environment.ts';
import { Retry } from '../try-loop/retry.ts';
import { runProgram } from '../try-loop/run-program.ts';
import type { InstalledVersion } from '../try-loop/try-loop.ts';
import { answers } from './answers.ts';
import type { LocalService } from './services.ts';

export interface DatabaseSettings {
  service: LocalService;
  url: string;
}

// A version without this file saves no projects.
const PROJECT_COMMAND = 'apps/cli/src/project-command.ts';
const MIGRATE = ['--disable-warning=ExperimentalWarning', 'apps/cli/src/main.ts', 'project', 'migrate'];
// The page waits for this. Each file of changes is applied whole or not at all, so cutting the
// command off harms nothing.
const LIMIT_MS = 30_000;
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
    const { service, url } = this.settings;
    if (this.isDone || !this.retry.isDue() || !(await answers(service, stop))) {
      return;
    }

    const result = await runProgram(process.execPath, MIGRATE, {
      cwd: folder,
      env: { ...pageEnvironment(process.env), BRIEFRENDER_DATABASE_URL: url },
      isKillable: true,
      stop,
      limitMs: LIMIT_MS,
    });
    if (stop.aborted) {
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
    this.report(result.stderr, say);
  }

  // Says each problem once, however often it is tried.
  private report(errorText: string, say: (line: string) => void): void {
    if (errorText === this.lastProblem) {
      return;
    }
    this.lastProblem = errorText;
    say('The database could not get the tables that this version needs, so saved projects may not work. It is tried again by itself, less and less often. The reason:');
    const lines = errorText.split('\n').filter((line) => line.trim() !== '');
    const shown = lines.length === 0 ? ['The command said nothing, or did not end in time.'] : lines.slice(0, MAX_SHOWN_LINES);
    shown.forEach((line) => say(`  ${printableLine(line, { maxLength: 300 })}`));
  }
}

async function savesProjects(folder: string): Promise<boolean> {
  const found = await stat(join(folder, PROJECT_COMMAND)).catch(() => null);
  return found !== null && found.isFile();
}
