// The `read` command: gathers what explains a repository into <folder>/source.json, the shape
// every reader of a source hands over. It only reads from GitHub, asks no model and never runs
// anything it reads. docs/reading-a-repository.md explains what it looks for.
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { printableJson, printableSentence, quoted } from '../../../packages/contracts/src/printable-text.ts';
import { SOURCE_MATERIAL_FILE } from '../../../packages/contracts/src/source-material.ts';
import type { SourceMaterial } from '../../../packages/contracts/src/source-material.ts';
import { findOutsideLink, outsideLinkRefusal, writeFileAtomically } from '../../media-executor/src/job-files.ts';
import { GitHubError } from '../../orchestrator/sources/github/github-errors.ts';
import { readRepository } from '../../orchestrator/sources/github/read-repository.ts';
import type { RepositoryToRead } from '../../orchestrator/sources/github/read-repository.ts';
import { QUESTION_IN_WORDS, REPOSITORY_QUESTIONS } from '../../orchestrator/sources/github/repository-questions.ts';
import type { CliIo } from './cli.ts';
import { parseRepository } from './collect-arguments.ts';
import { readToken } from './collect-command.ts';
import type { CollectEnvironment } from './collect-command.ts';
import { findUnwritableOutput } from './output-folder.ts';
import { fileSystemError } from './plan-files.ts';

export const READ_USAGE_LINE = 'Usage: npm run cli -- read github <owner>/<repo> --out <folder> [--ref <branch, tag or commit>] [--path <folder in the repository>]';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

interface ReadArguments {
  target: RepositoryToRead;
  folder: string;
}

function isBlank(value: string | undefined): boolean {
  return value !== undefined && value.trim() === '';
}

// argv is what follows 'read'. A refusal is one sentence.
function parseReadArguments(argv: string[]): { args: ReadArguments } | { refusal: string } {
  const options = { out: { type: 'string' }, ref: { type: 'string' }, path: { type: 'string' } } as const;
  let words;
  try {
    words = parseArgs({ args: argv, allowPositionals: true, options });
  } catch {
    // parseArgs throws on an unknown option or a missing option value.
    return { refusal: READ_USAGE_LINE };
  }
  const { out: folder, ref, path } = words.values;
  const [source, repositoryText, ...others] = words.positionals;
  // A blank option is often an unset shell variable, which would otherwise mean something else.
  const hasBlankOption = [folder, ref, path].some(isBlank);
  if (source !== 'github' || repositoryText === undefined || others.length > 0 || folder === undefined || hasBlankOption) {
    return { refusal: READ_USAGE_LINE };
  }
  const repository = parseRepository(repositoryText);
  if (repository === null) {
    return { refusal: `${quoted(repositoryText)} is not a GitHub repository name; write it as <owner>/<repo>.` };
  }
  return { args: { folder, target: { ...repository, ref, path } } };
}

function summaryLines(material: SourceMaterial, path: string): string[] {
  const { passages, gaps, licence } = material;
  const countFor = (question: string) => passages.filter((passage) => passage.helps_with === question).length;
  const counts = REPOSITORY_QUESTIONS.map((question) => `${QUESTION_IN_WORDS[question]}: ${countFor(question)}`);
  return [
    `Read ${material.title} at commit ${material.origin.commit?.slice(0, 7)}: ${passages.length} passages`,
    `Passages by question: ${counts.join(', ')}`,
    `Licence: ${licence ?? 'none found, so ask the owners before showing their code or pictures'}`,
    ...gaps.map((gap) => `Note: ${gap.place}: ${gap.reason}`),
    `Wrote ${path}`,
  ].map(printableSentence);
}

// argv is what follows 'read'.
export async function runReadCommand(argv: string[], io: CliIo, environment: CollectEnvironment): Promise<number> {
  const parsed = parseReadArguments(argv);
  if ('refusal' in parsed) {
    io.stderr.write(`${parsed.refusal}\n`);
    return EXIT_USAGE;
  }
  const { folder, target } = parsed.args;
  const refuse = (sentence: string) => {
    io.stderr.write(`${sentence}\n`);
    return EXIT_FAILED;
  };

  // Before the first request: finding these out afterwards would waste the requests.
  const outsideLink = await findOutsideLink(folder, [SOURCE_MATERIAL_FILE]);
  if (outsideLink !== null) {
    return refuse(outsideLinkRefusal(outsideLink, 'written'));
  }
  const unwritable = await findUnwritableOutput(folder, SOURCE_MATERIAL_FILE);
  if (unwritable !== null) {
    return refuse(`Cannot write output: ${unwritable.path} (${unwritable.code})`);
  }

  let material: SourceMaterial;
  try {
    const now = environment.now ?? (() => new Date());
    material = await readRepository(target, { fetch: environment.fetch, token: readToken(environment.env), now });
  } catch (error) {
    if (!(error instanceof GitHubError)) throw error;
    return refuse(error.message);
  }

  const path = join(folder, SOURCE_MATERIAL_FILE);
  try {
    await mkdir(folder, { recursive: true });
    // Escaped, so the file is safe to show in a terminal too; the JSON means the same.
    await writeFileAtomically(path, `${printableJson(material, 2)}\n`);
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    return refuse(`Cannot write output: ${fileError.path ?? path} (${fileError.code})`);
  }
  io.stdout.write(`${summaryLines(material, path).join('\n')}\n`);
  return EXIT_OK;
}
