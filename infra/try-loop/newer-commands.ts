// The commands themselves run from the user's own checkout, which nothing updates. This finds out
// whether a version that was taken into `trying` brings newer ones. It only reads.
import { runGit } from './git.ts';

const COMMAND_FOLDERS = ['infra/try-loop', 'infra/local'];

// Null when the user's checkout has the same commands, or newer ones.
export async function findNewerCommands(root: string, commit: string, branch: string | null): Promise<string | null> {
  const differing = await runGit(root, ['diff-tree', '-r', '--name-only', 'HEAD', commit, '--', ...COMMAND_FOLDERS]);
  // Files can also differ because the tried branch is behind. Then it has no commit of its own
  // that touches them.
  const newCommits = await runGit(root, ['rev-list', '--max-count=1', `HEAD..${commit}`, '--', ...COMMAND_FOLDERS]);
  if (differing.stdout.trim() === '' || newCommits.stdout.trim() === '') {
    return null;
  }
  const ownBranch = await runGit(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const isPullEnough = branch !== null && ownBranch.stdout.trim() === branch;
  const when = isPullEnough ? 'Get it with' : 'When it is merged into main, get it with';
  return `These commands (on, off, try) have a newer version. ${when}: npm run off, then git pull, then npm run on.`;
}
