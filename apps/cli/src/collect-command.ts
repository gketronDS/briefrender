// The `collect` command: reads what a repository delivered, and in what state, and writes it
// to <folder>/repository-evidence.json. It only reads from GitHub and changes nothing there.
//
// Every refusal is one plain sentence. The token is used for the requests alone: it is never
// printed or written, and an unexpected error's message is never shown.
import { randomBytes } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RepositoryEvidence } from '../../../packages/contracts/src/repository-evidence.ts';
import { collectRepositoryEvidence } from '../../orchestrator/sources/github/collect-evidence.ts';
import { createGitHubClient } from '../../orchestrator/sources/github/github-client.ts';
import { GitHubError, tokenMalformed } from '../../orchestrator/sources/github/github-errors.ts';
import type { CliIo } from './cli.ts';
import { parseCollectArguments } from './collect-arguments.ts';
import { fileSystemError } from './plan-files.ts';
import { escapeInvisible } from './safe-text.ts';

export { COLLECT_USAGE_LINE } from './collect-arguments.ts';

const EVIDENCE_FILE = 'repository-evidence.json';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

// What the command may read from the outside world. The environment main.ts builds for the
// plan command fits this type too; tests pass their own, so no test can reach GitHub.
export interface CollectEnvironment {
  env: Readonly<Record<string, string | undefined>>;
  fetch: typeof fetch;
  // The clock; the real one when absent.
  now?: () => Date;
}

// The first of the two variables that is set. A token with a character that cannot stand in a
// header is refused here, because fetch would name the whole header, token included, in its
// error.
function readToken(env: CollectEnvironment['env']): string | null {
  for (const variableName of ['GITHUB_TOKEN', 'GH_TOKEN']) {
    const token = env[variableName];
    if (token === undefined || token === '') {
      continue;
    }
    if (!/^[\x21-\x7e]+$/.test(token)) {
      throw tokenMalformed(variableName);
    }
    return token;
  }
  return null;
}

// Written under a temporary name and renamed, so a reader never sees half a file.
async function writeEvidence(folder: string, evidence: RepositoryEvidence): Promise<string> {
  await mkdir(folder, { recursive: true });
  const path = join(folder, EVIDENCE_FILE);
  const temporaryPath = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  // Titles are other people's text: escaping keeps the file safe to show in a terminal, and
  // the JSON means exactly the same.
  const text = `${escapeInvisible(JSON.stringify(evidence, null, 2))}\n`;
  try {
    await writeFile(temporaryPath, text);
    await rename(temporaryPath, path);
  } finally {
    await rm(temporaryPath, { force: true });
  }
  return path;
}

// argv is what follows 'collect'.
export async function runCollectCommand(argv: string[], io: CliIo, environment: CollectEnvironment): Promise<number> {
  const parsed = parseCollectArguments(argv);
  if ('refusal' in parsed) {
    io.stderr.write(`${parsed.refusal.message}\n`);
    return EXIT_USAGE;
  }
  const args = parsed.args;

  let evidence: RepositoryEvidence;
  try {
    const token = readToken(environment.env);
    const client = createGitHubClient({ repository: args.repository, fetch: environment.fetch, token });
    const now = environment.now ?? (() => new Date());
    evidence = await collectRepositoryEvidence(client, { selection: args.selection, sizes: args.sizes, now });
  } catch (error) {
    if (!(error instanceof GitHubError)) throw error;
    io.stderr.write(`${error.message}\n`);
    return EXIT_FAILED;
  }

  let evidencePath: string;
  try {
    evidencePath = await writeEvidence(args.folder, evidence);
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    io.stderr.write(`Cannot write output: ${fileError.path ?? args.folder} (${fileError.code})\n`);
    return EXIT_FAILED;
  }

  io.stdout.write(`Wrote ${evidencePath}\n`);
  return EXIT_OK;
}
