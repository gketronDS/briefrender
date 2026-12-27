// Reads what the user typed after `npm run try --` or `npm run on --`.
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

export const MAIN_BRANCH = 'main';
// The branch the agent pushes its fixes to. This is the only place that names it.
export const FIX_BRANCH = 'claude/project-thread-34594r';
// Main is followed too, so that a merged pull request arrives by itself. It stands first: it is
// taken when both are equally new.
export const DEFAULT_BRANCHES = [MAIN_BRANCH, FIX_BRANCH];
export const TRY_USAGE_LINE = 'Usage: npm run try -- <folder> [--branch <name>] [--port <n>]';

// The same as the `script` command's own, so that the address in the browser stays the same.
const DEFAULT_PORT = 4180;
const HIGHEST_PORT = 65_535;

export interface TryArguments {
  // As an absolute path; null when none was typed. For `try` a job folder, for `on` the folder
  // that holds them.
  folder: string | null;
  // The branches to follow. Not checked yet: only Git knows which names are allowed (see
  // isBranchName).
  branches: string[];
  port: number;
}

// Null for bad usage. `typedIn` is the folder the user was in: npm starts the script in the
// repository's root, so a relative path must not be read from there.
export function parseTryArguments(argv: string[], typedIn: string): TryArguments | null {
  let parsed;
  try {
    const options = { branch: { type: 'string' }, port: { type: 'string' } } as const;
    parsed = parseArgs({ args: argv, allowPositionals: true, options });
  } catch {
    return null;
  }
  const folder = parsed.positionals[0];
  const portText = parsed.values.port ?? String(DEFAULT_PORT);
  const port = Number(portText);
  // Port 0 (any free one) is refused: the address would change with every update, and
  // "reload the page" would not work.
  const isPort = /^\d{1,5}$/.test(portText) && port >= 1 && port <= HIGHEST_PORT;
  if (parsed.positionals.length > 1 || folder?.trim() === '' || !isPort) {
    return null;
  }
  const branches = parsed.values.branch === undefined ? DEFAULT_BRANCHES : [parsed.values.branch];
  return { folder: folder === undefined ? null : resolve(typedIn, folder), branches, port };
}
