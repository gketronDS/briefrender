// The branch on GitHub: is its name allowed, where does it stand, and fetching it.
import { runGit, gitProblem } from './git.ts';

const LOOK_LIMIT_MS = 30_000;
const FETCHED_BRANCHES = 'refs/try/branches/';

// True when Git accepts the name exactly as it was typed.
export async function isBranchName(folder: string, name: string): Promise<boolean> {
  if (name.startsWith('-')) {
    return false;
  }
  const checked = await runGit(folder, ['check-ref-format', '--branch', name]);
  // Git expands a name such as @{-1} to the branch the user was on before; that is not what
  // was typed.
  return checked.exitCode === 0 && checked.stdout === `${name}\n`;
}

export type BranchLook =
  | { status: 'found'; commit: string }
  | { status: 'gone' }
  | { status: 'unreachable'; problem: string };

// Asks only for the commit, which is quick and writes nothing.
export async function lookAtBranch(folder: string, address: string, branch: string, stop: AbortSignal): Promise<BranchLook> {
  const refName = `refs/heads/${branch}`;
  const listed = await runGit(folder, ['ls-remote', address, refName], { stop, limitMs: LOOK_LIMIT_MS });
  if (listed.exitCode !== 0) {
    // No exit code: it was cut off.
    const problem = listed.exitCode === null ? 'no answer in time' : gitProblem(listed);
    return { status: 'unreachable', problem };
  }
  // Git also lists longer names that end in refName, so the whole name is compared.
  const lines = listed.stdout.split('\n').map((line) => line.split('\t'));
  const commit = lines.find(([, name]) => name === refName)?.[0];
  return commit === undefined ? { status: 'gone' } : { status: 'found', commit };
}

// Fetches the branch and returns the commit it got, which can be newer than the one looked at.
export async function fetchBranch(folder: string, address: string, branch: string): Promise<BranchLook> {
  const refName = FETCHED_BRANCHES + branch;
  await forgetOtherBranches(folder, refName);
  // '+' accepts a branch that was started again from another commit (a force-push).
  // FETCH_HEAD belongs to the user's own fetches, so it is not written.
  const refspec = `+refs/heads/${branch}:${refName}`;
  const fetched = await runGit(folder, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', address, refspec]);
  if (fetched.exitCode !== 0) {
    return { status: 'unreachable', problem: gitProblem(fetched) };
  }
  const commit = await runGit(folder, ['rev-parse', '--verify', `${refName}^{commit}`]);
  if (commit.exitCode !== 0) {
    return { status: 'unreachable', problem: gitProblem(commit) };
  }
  return { status: 'found', commit: commit.stdout.trim() };
}

// Git cannot keep the branches `fix` and `fix/more` at the same time, nor, on a Mac, `fix` and
// `Fix`. So only the branch now followed is kept.
async function forgetOtherBranches(folder: string, keptRefName: string): Promise<void> {
  const listed = await runGit(folder, ['for-each-ref', '--format=%(refname)', FETCHED_BRANCHES]);
  const others = listed.stdout.split('\n').filter((name) => name !== '' && name !== keptRefName);
  for (const name of others) {
    await runGit(folder, ['update-ref', '-d', name]);
  }
}
