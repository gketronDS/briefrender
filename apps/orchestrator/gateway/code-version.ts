// Which version of this program's code is running: the git commit, and whether tracked files were
// changed since. Every record of a trace carries it. Nothing else about the repository is given
// away: no branch, tag, folder or user.
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runNativeProgram } from '../../media-executor/src/native-program.ts';

const CODE_FOLDER = fileURLToPath(new URL('../../../', import.meta.url));

// It usually takes a few hundredths of a second.
const TIME_LIMIT_MS = 1_000;
// The commit is on the first line, and one line about a changed file is enough.
const MAX_OUTPUT_BYTES = 10_000;

// 40 characters for SHA-1, 64 for SHA-256.
const COMMIT_LINE = /^# branch\.oid ([0-9a-f]{40}|[0-9a-f]{64})$/;

let versionOfThisProcess: Promise<string | null> | undefined;

// Looked up once, because the code that runs stays the same when the files change later. Never
// rejects; null when the version is not known.
export function codeVersion(): Promise<string | null> {
  versionOfThisProcess ??= findCodeVersion(CODE_FOLDER);
  return versionOfThisProcess;
}

// The commit's hash, with '-changed' after it when tracked files differ from it. Null when there
// is no git here, as in a zip download or a Docker image.
export async function findCodeVersion(folder: string): Promise<string | null> {
  // A folder, or a file in a worktree.
  const gitPath = join(folder, '.git');
  try {
    await stat(gitPath);
  } catch {
    return null;
  }
  // Both places are given, so git does not search for a repository in the folders above.
  // runNativeProgram hands on PATH alone, so GIT_DIR, HOME and the like play no part.
  const place = [`--git-dir=${gitPath}`, `--work-tree=${folder}`];
  // Read only: no lock file, and no file system monitor. To compare a file whose time changed, git
  // may still run a content filter (`filter.<name>.clean`) that the repository's own settings name.
  // Whoever can write those settings, beside this code, could change the code as well.
  const readOnly = ['--no-optional-locks', '-c', 'core.fsmonitor=false'];
  const status = ['status', '--porcelain=v2', '--branch', '--no-ahead-behind', '--untracked-files=no', '--no-renames'];
  const run = await runNativeProgram('git', [...place, ...readOnly, ...status], { timeoutMs: TIME_LIMIT_MS, maxStdoutBytes: MAX_OUTPUT_BYTES });
  return run.outcome === 'finished' ? versionFrom(run.stdout) : null;
}

// Lines that start with '#' are about the commit and the branch; every other one is a changed file.
function versionFrom(statusOutput: string): string | null {
  const lines = statusOutput.split('\n').filter((line) => line !== '');
  const commit = lines.map((line) => COMMIT_LINE.exec(line)?.[1]).find((hash) => hash !== undefined);
  if (commit === undefined) {
    return null;
  }
  const hasChanges = lines.some((line) => !line.startsWith('#'));
  return hasChanges ? `${commit}-changed` : commit;
}
