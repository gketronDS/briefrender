// The tried version: a Git worktree of its own in the folder `trying`, at a detached commit.
// Everything that reads or changes that folder's Git state is here. Nothing here ever resets,
// stashes or cleans, and nothing passes --force.
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { printableLine } from '../../packages/contracts/src/printable-text.ts';
import { gitProblem, runGit } from './git.ts';

const TRYING = 'trying';
// The commit the loop last checked out. HEAD elsewhere means that the user moved it.
const CURRENT_REF = 'refs/try/current';
// The commit the loop is about to check out. Without it, a crash between the checkout and the
// writing of CURRENT_REF would look like a change made by the user.
const NEXT_REF = 'refs/try/next';
const MAX_LISTED_FILES = 10;

export interface TriedCopy {
  // The root of the user's own checkout. Git commands that concern no worktree run here.
  root: string;
  // The folder `trying`.
  path: string;
  gitFolder: string;
  // Holds the loop's own two small files, inside the .git folder: the lock and the branch name.
  stateFolder: string;
}

export type CopyLook = { status: 'missing' } | { status: 'foreign' } | { status: 'ours'; commit: string };

async function absoluteGitPath(folder: string, question: string): Promise<string | null> {
  const answer = await runGit(folder, ['rev-parse', '--path-format=absolute', question]);
  if (answer.exitCode !== 0) {
    return null;
  }
  // Without the last line break only: a folder's name may end in a space. Real paths are
  // compared because on a Mac /tmp is a link to /private/tmp.
  return await realpath(answer.stdout.replace(/\n$/, '')).catch(() => null);
}

export async function openTriedCopy(checkoutRoot: string): Promise<{ ok: true; copy: TriedCopy } | { ok: false; problem: string }> {
  const root = await realpath(checkoutRoot);
  const toplevel = await absoluteGitPath(root, '--show-toplevel');
  const gitFolder = await absoluteGitPath(root, '--git-common-dir');
  if (toplevel !== root || gitFolder === null) {
    return { ok: false, problem: `Git does not see ${printableLine(root, { maxLength: 300 })} as a clone of the repository; make it with git clone.` };
  }
  // All worktrees share the refs above, and `trying` is itself a worktree.
  if ((await absoluteGitPath(root, '--git-dir')) !== gitFolder) {
    const mainFolder = printableLine(dirname(gitFolder), { maxLength: 300 });
    return { ok: false, problem: `this folder is a worktree, such as the tried version itself; run the command in ${mainFolder}.` };
  }
  const stateFolder = join(gitFolder, 'briefrender-try');
  await mkdir(stateFolder, { recursive: true });
  return { ok: true, copy: { root, path: join(root, TRYING), gitFolder, stateFolder } };
}

export async function lookAtCopy(copy: TriedCopy): Promise<CopyLook> {
  const entry = await lstat(copy.path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (entry === null) {
    return { status: 'missing' };
  }
  // In a folder without a .git of its own, Git answers for the checkout around it.
  const isOwnRoot = entry.isDirectory() && (await absoluteGitPath(copy.path, '--show-toplevel')) === copy.path;
  const isSameRepository = isOwnRoot && (await absoluteGitPath(copy.path, '--git-common-dir')) === copy.gitFolder;
  const head = isSameRepository ? await readCommit(copy.path, 'HEAD') : null;
  return head === null ? { status: 'foreign' } : { status: 'ours', commit: head };
}

async function readCommit(folder: string, name: string): Promise<string | null> {
  const read = await runGit(folder, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`]);
  return read.exitCode === 0 ? read.stdout.trim() : null;
}

// Which branch the tried version was taken from, or null.
export async function readCopyBranch(copy: TriedCopy): Promise<string | null> {
  return await readFile(join(copy.stateFolder, 'branch'), 'utf8').catch(() => null);
}

function listFiles(paths: string[]): string[] {
  const listed = paths.slice(0, MAX_LISTED_FILES).map((path) => `  ${printableLine(path, { maxLength: 300 })}`);
  const restCount = paths.length - listed.length;
  return restCount > 0 ? [...listed, `  and ${restCount} more`] : listed;
}

function splitAtNull(output: string): string[] {
  return output.split('\0').filter((part) => part !== '');
}

// Why the tried version must not be replaced by `target` now, as lines to print. Null when it
// may be. When Git cannot answer, that counts as a reason too.
export async function findReasonToWait(copy: TriedCopy, target: string): Promise<string[] | null> {
  const look = await lookAtCopy(copy);
  if (look.status === 'missing') {
    return null;
  }
  if (look.status === 'foreign') {
    return ['The folder trying is no longer a worktree of this repository.'];
  }

  const ownCommits = [await readCommit(copy.root, CURRENT_REF), await readCommit(copy.root, NEXT_REF)];
  if (!ownCommits.includes(look.commit)) {
    return [
      `The folder trying is at a commit that this command did not put there: ${look.commit.slice(0, 7)}`,
      'If it is your own, first run "git branch <name>" in that folder: a copy of the folder does not keep a commit.',
    ];
  }

  // -z: the names come as they are, without quotes. A line is two letters, a space and the name.
  const status = await runGit(copy.path, ['status', '--porcelain', '--untracked-files=no', '--no-renames', '-z']);
  if (status.exitCode !== 0) {
    return [`Git could not look for changes in the folder trying: ${gitProblem(status)}`];
  }
  const changedFiles = splitAtNull(status.stdout).map((line) => line.slice(3));
  if (changedFiles.length > 0) {
    return ['Files in the folder trying were changed:', ...listFiles(changedFiles)];
  }

  if (await isIndexLocked(copy)) {
    return [
      'Another Git program is using the folder trying, or was cut off there (its file index.lock exists).',
      'If one is at work, this passes by itself.',
    ];
  }

  const inTheWay = await findFilesInTheWay(copy, look.commit, target);
  if (inTheWay.length > 0) {
    return ['The new version has files where the folder trying has files of yours:', ...listFiles(inTheWay)];
  }
  return null;
}

// Git refuses a checkout while this file exists. Seen before the page is stopped for it.
async function isIndexLocked(copy: TriedCopy): Promise<boolean> {
  const worktreeFolder = await absoluteGitPath(copy.path, '--git-dir');
  if (worktreeFolder === null) {
    return false;
  }
  const lock = await lstat(join(worktreeFolder, 'index.lock')).catch(() => null);
  return lock !== null;
}

// Files Git does not track that stand where the target has a file. Git would refuse such a
// checkout, but only after the page was stopped for it. So it is found out before.
async function findFilesInTheWay(copy: TriedCopy, current: string, target: string): Promise<string[]> {
  const added = await runGit(copy.path, ['diff-tree', '-r', '-z', '--no-renames', '--diff-filter=A', '--name-only', current, target]);
  const tracked = await runGit(copy.path, ['ls-tree', '-r', '-z', '--name-only', current]);
  // In small letters: on a Mac, README.md stands where Readme.md goes, but it is no file of the
  // user's. Where this misses something, Git itself still refuses.
  const trackedNames = new Set(splitAtNull(tracked.stdout).map((name) => name.toLowerCase()));

  const inTheWay = new Set<string>();
  for (const path of splitAtNull(added.stdout)) {
    for (const found of await findInTheWayOf(copy, path)) {
      if (!trackedNames.has(found.toLowerCase())) {
        inTheWay.add(found);
      }
    }
  }
  return [...inTheWay];
}

// What stands in the place of the new file `path`, or of one of the folders above it.
async function findInTheWayOf(copy: TriedCopy, path: string): Promise<string[]> {
  const parts = path.split('/');
  for (let count = 1; count <= parts.length; count += 1) {
    const partPath = parts.slice(0, count).join('/');
    const entry = await lstat(join(copy.path, partPath)).catch(() => null);
    if (entry === null) {
      return [];
    }
    if (!entry.isDirectory()) {
      return [partPath];
    }
  }
  // A folder stands where the file goes. Only untracked files in it matter.
  const untracked = await runGit(copy.path, ['ls-files', '--others', '-z', '--', `:(literal)${path}`]);
  return splitAtNull(untracked.stdout);
}

// Puts the tried version at `commit`. Null when done, otherwise Git's reason.
export async function checkOutCopy(copy: TriedCopy, commit: string, branch: string): Promise<string | null> {
  const announced = await runGit(copy.root, ['update-ref', NEXT_REF, commit]);
  if (announced.exitCode !== 0) {
    return gitProblem(announced);
  }
  const look = await lookAtCopy(copy);
  const isAlreadyThere = look.status === 'ours' && look.commit === commit;
  if (!isAlreadyThere) {
    // --no-overwrite-ignore: Git otherwise replaces a file of the user's without a word when
    // .gitignore names it.
    const changed =
      look.status === 'missing'
        ? await addWorktree(copy, commit)
        : await runGit(copy.path, ['checkout', '--quiet', '--no-overwrite-ignore', '--detach', commit]);
    if (changed.exitCode !== 0) {
      return gitProblem(changed);
    }
  }
  await writeFile(join(copy.stateFolder, 'branch'), branch);
  const recorded = await runGit(copy.root, ['update-ref', CURRENT_REF, commit]);
  return recorded.exitCode === 0 ? null : gitProblem(recorded);
}

// Only for when the folder does not exist.
async function addWorktree(copy: TriedCopy, commit: string) {
  // When the user deleted the folder, Git still has it on its list and would refuse. Only this
  // one record is removed: `worktree prune` would also take those of the user's worktrees that
  // are out of reach, on a disk that is not mounted for example. It is unlocked first, because
  // Git locks the record while it adds a worktree, and a crash leaves the lock behind. --force
  // would do both, but would also delete the folder if it came back at this moment. Git refuses
  // both when there is no record; that is the normal case at the first start.
  await runGit(copy.root, ['worktree', 'unlock', copy.path]);
  await runGit(copy.root, ['worktree', 'remove', copy.path]);
  return await runGit(copy.root, ['worktree', 'add', '--quiet', '--detach', copy.path, commit]);
}

// The first line of the commit's message, not yet safe to print.
export async function readSubject(copy: TriedCopy, commit: string): Promise<string> {
  const read = await runGit(copy.root, ['log', '-1', '--no-show-signature', '--format=%s', commit]);
  return read.stdout.trimEnd();
}
