// The `draft` command: turns the record that `collect` wrote into a first brief for a client
// update, <folder>/brief.json. No model is asked and nothing is sent anywhere. The brief is
// meant to be read, and changed where its words are not right, before `brief` makes the slides.
// docs/client-update.md explains what it says and what it cannot know.
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { MAX_BRIEF_BYTES } from '../../../packages/contracts/src/brief.ts';
import type { Brief } from '../../../packages/contracts/src/brief.ts';
import { printableJson } from '../../../packages/contracts/src/printable-text.ts';
import { readFileSafely } from '../../media-executor/src/brief-deck/safe-file.ts';
import { findOutsideLink, outsideLinkRefusal, writeFileAtomically } from '../../media-executor/src/job-files.ts';
import { draftBrief } from '../../orchestrator/sources/github/draft-brief.ts';
import { draftWarnings } from '../../orchestrator/sources/github/draft-warnings.ts';
import type { CliIo } from './cli.ts';
import { readEvidenceFile } from './facts-files.ts';
import { fileSystemError } from './plan-files.ts';

export const DRAFT_USAGE_LINE = 'Usage: npm run cli -- draft <folder> [--replace]';

const BRIEF_FILE = 'brief.json';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

interface DraftArguments {
  folder: string;
  // Whether a different brief.json that is already there may be overwritten.
  replace: boolean;
}

// argv is what follows 'draft'. Anything but one folder is bad usage (null).
function parseDraftArguments(argv: string[]): DraftArguments | null {
  try {
    const { positionals, values } = parseArgs({ args: argv, allowPositionals: true, options: { replace: { type: 'boolean' } } });
    const [folder, ...others] = positionals;
    // A blank folder, often an unset shell variable, would otherwise mean the current one.
    if (folder === undefined || folder.trim() === '' || others.length > 0) {
      return null;
    }
    return { folder, replace: values.replace === true };
  } catch {
    return null;
  }
}

export async function runDraftCommand(argv: string[], io: CliIo): Promise<number> {
  const args = parseDraftArguments(argv);
  if (args === null) {
    io.stderr.write(`${DRAFT_USAGE_LINE}\n`);
    return EXIT_USAGE;
  }
  const refuse = (sentence: string) => {
    io.stderr.write(`${sentence}\n`);
    return EXIT_FAILED;
  };

  const outsideLink = await findOutsideLink(args.folder, [BRIEF_FILE]);
  if (outsideLink !== null) {
    return refuse(outsideLinkRefusal(outsideLink, 'written'));
  }
  const reading = await readEvidenceFile(args.folder);
  if ('issue' in reading) {
    return refuse(reading.issue.message);
  }
  const evidence = reading.value;
  if (evidence.not_read !== undefined) {
    return refuse('Cannot make a brief: GitHub stopped this collection before every pull request was read, so its totals would be wrong. Collect again.');
  }
  const brief = draftBrief(evidence);
  if (brief === null) {
    return refuse('Cannot make a brief: the record lists no pull request. Collect other days or numbers.');
  }

  const briefPath = join(args.folder, BRIEF_FILE);
  // Escaped, so the file is safe to show in a terminal too; the JSON means the same.
  const text = `${printableJson(brief, 2)}\n`;
  if (!args.replace && (await holdsAnotherText(briefPath, text))) {
    return refuse(`${briefPath} is already there and is different, perhaps because you changed it. Move it, or add --replace to write over it. Nothing was written.`);
  }
  try {
    await mkdir(args.folder, { recursive: true });
    await writeFileAtomically(briefPath, text);
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    return refuse(`Cannot write output: ${fileError.path ?? briefPath} (${fileError.code})`);
  }
  io.stdout.write(`${[...summaryLines(brief, briefPath), ...draftWarnings(evidence.pull_requests)].join('\n')}\n`);
  return EXIT_OK;
}

// True for anything at the path that is not this very text, also when it cannot be read.
async function holdsAnotherText(path: string, text: string): Promise<boolean> {
  const existing = await readFileSafely(path, { maxBytes: MAX_BRIEF_BYTES });
  if (existing.status === 'read') {
    return !Buffer.from(text).equals(existing.bytes);
  }
  const isMissing = typeof existing.reason === 'object' && existing.reason.errorCode === 'ENOENT';
  return !isMissing;
}

function summaryLines(brief: Brief, briefPath: string): string[] {
  return [
    `Brief: ${brief.slides.length} slides, ${brief.facts.length} facts, all from the repository's record`,
    `Wrote ${briefPath}`,
    'The changes are named by their pull request titles, which their authors wrote. Read the brief before a client sees it, and change what is not clear.',
  ];
}
