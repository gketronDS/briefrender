// The followed branches on GitHub: are their names allowed, where do they stand, fetching them,
// and which of them has the newest version.
import { MAIN_BRANCH } from './arguments.ts';
import { runGit, gitProblem } from './git.ts';

const LOOK_LIMIT_MS = 30_000;
const FETCHED_BRANCHES = 'refs/try/branches/';
// Where this repository keeps main: as the loop fetched it, which it does only while it follows
// main, and as the user's own last `git fetch` or `git pull` left it.
export const MAIN_REFS = [`${FETCHED_BRANCHES}${MAIN_BRANCH}`, 'refs/remotes/origin/main'];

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

// The address Git would really use. A setting of the user's (url.<other>.insteadOf) can replace
// the one it is given.
export async function readRealAddress(folder: string, address: string): Promise<string> {
  const read = await runGit(folder, ['ls-remote', '--get-url', address]);
  return read.stdout.replace(/\n$/, '');
}

// A branch and its newest commit.
export interface BranchHead {
  branch: string;
  commit: string;
}

// `heads` holds the followed branches that exist, in the order they were asked for; at least one.
export type BranchLook =
  | { status: 'found'; heads: BranchHead[] }
  | { status: 'gone' }
  | { status: 'unreachable'; problem: string };

// Asks only for the commits, which is quick and writes nothing.
export async function lookAtBranches(folder: string, address: string, branches: string[], stop: AbortSignal): Promise<BranchLook> {
  const refNames = branches.map((branch) => `refs/heads/${branch}`);
  const listed = await runGit(folder, ['ls-remote', address, ...refNames], { stop, limitMs: LOOK_LIMIT_MS });
  if (listed.exitCode !== 0) {
    // No exit code: it was cut off.
    const problem = listed.exitCode === null ? 'no answer in time' : gitProblem(listed);
    return { status: 'unreachable', problem };
  }
  // Git also lists longer names that end in one of these, so the whole name is compared.
  const lines = listed.stdout.split('\n').map((line) => line.split('\t'));
  const heads: BranchHead[] = [];
  for (const branch of branches) {
    const commit = lines.find(([, name]) => name === `refs/heads/${branch}`)?.[0];
    if (commit !== undefined) {
      heads.push({ branch, commit });
    }
  }
  return heads.length === 0 ? { status: 'gone' } : { status: 'found', heads };
}

// Fetches the branches and returns the commits it got, which can be newer than those looked at.
export async function fetchBranches(folder: string, address: string, branches: string[]): Promise<BranchLook> {
  await forgetOtherBranches(folder, branches);
  // '+' accepts a branch that was started again from another commit (a force-push).
  // FETCH_HEAD belongs to the user's own fetches, so it is not written.
  const refspecs = branches.map((branch) => `+refs/heads/${branch}:${FETCHED_BRANCHES}${branch}`);
  const fetched = await runGit(folder, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', address, ...refspecs]);
  if (fetched.exitCode !== 0) {
    return { status: 'unreachable', problem: gitProblem(fetched) };
  }
  const heads: BranchHead[] = [];
  for (const branch of branches) {
    const commit = await runGit(folder, ['rev-parse', '--verify', `${FETCHED_BRANCHES}${branch}^{commit}`]);
    if (commit.exitCode !== 0) {
      return { status: 'unreachable', problem: gitProblem(commit) };
    }
    heads.push({ branch, commit: commit.stdout.trim() });
  }
  return { status: 'found', heads };
}

// Git cannot keep the branches `fix` and `fix/more` at the same time, nor, on a Mac, `fix` and
// `Fix`. So only the branches now followed are kept.
async function forgetOtherBranches(folder: string, keptBranches: string[]): Promise<void> {
  const keptRefNames = keptBranches.map((branch) => FETCHED_BRANCHES + branch);
  const listed = await runGit(folder, ['for-each-ref', '--format=%(refname)', FETCHED_BRANCHES]);
  const others = listed.stdout.split('\n').filter((name) => name !== '' && !keptRefNames.includes(name));
  for (const name of others) {
    await runGit(folder, ['update-ref', '-d', name]);
  }
}

// The version to run.
export interface Version extends BranchHead {
  // When this is main: a followed branch with commits that main does not have.
  leftOut: BranchHead | null;
}

// Chooses the branch whose last commit has the newest date. On equal dates the first one stays,
// which is main. All commits must have been fetched.
export async function chooseVersion(folder: string, heads: BranchHead[]): Promise<Version> {
  let newest = heads[0] as BranchHead;
  let newestDate = await readCommitDate(folder, newest.commit);
  for (const head of heads.slice(1)) {
    const date = await readCommitDate(folder, head.commit);
    if (date > newestDate) {
      newest = head;
      newestDate = date;
    }
  }

  if (newest.branch !== MAIN_BRANCH) {
    return { ...newest, leftOut: null };
  }
  for (const head of heads) {
    // Git ends with 0 when all of the branch is in main, also for main itself.
    const isInMain = await runGit(folder, ['merge-base', '--is-ancestor', head.commit, newest.commit]);
    if (isInMain.exitCode !== 0) {
      return { ...newest, leftOut: head };
    }
  }
  return { ...newest, leftOut: null };
}

// In seconds. The committer date, because it also changes when a commit is moved (rebased).
async function readCommitDate(folder: string, commit: string): Promise<number> {
  const read = await runGit(folder, ['log', '-1', '--no-show-signature', '--format=%ct', commit]);
  return Number(read.stdout.trim());
}
