// Measures how many lines a pull request changes and warns when it is too big to review well.
// It only warns, so a large one can still be merged. Run by .github/workflows/pull-request-size.yml.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

// The review budget in AGENTS.md: added plus deleted lines, with tests, generated files and lock files.
const LINE_LIMIT = 200;

export interface FileChange {
  path: string;
  /** Added plus deleted lines, or null for a binary file, which has no lines. */
  changedLines: number | null;
}

/** Reads `git diff --numstat`: one "added<tab>deleted<tab>path" line per file, with "-" for a binary file. */
export function readNumstat(numstat: string): FileChange[] {
  const lines = numstat.split('\n').filter((line) => line !== '');
  return lines.map((line) => {
    const match = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
    if (match === null) {
      throw new Error(`Could not read this line of git's output: ${line}`);
    }
    const [, added, deleted, path] = match;
    const isBinary = added === '-';
    return { path, changedLines: isBinary ? null : Number(added) + Number(deleted) };
  });
}

export function measureSize(files: FileChange[]): { isOverLimit: boolean; headline: string } {
  const changedLines = files.reduce((total, file) => total + (file.changedLines ?? 0), 0);
  const isOverLimit = changedLines > LINE_LIMIT;
  const verdict = isOverLimit ? 'over' : 'within';
  let headline = `Changed lines: ${changedLines.toLocaleString('en-US')}, ${verdict} the limit of ${LINE_LIMIT}`;

  // Say it out loud, or a large picture or video would look like no change at all.
  const binaryCount = files.filter((file) => file.changedLines === null).length;
  if (binaryCount > 0) {
    headline += ` (binary files not counted: ${binaryCount})`;
  }
  return { isOverLimit, headline };
}

/** The text on the check's page: the headline, then the files that change the most. */
function writeSummary(headline: string, files: FileChange[]): string {
  const largestFirst = files.toSorted((a, b) => (b.changedLines ?? 0) - (a.changedLines ?? 0));
  const rows = largestFirst.slice(0, 10).map((file) => `    ${file.changedLines ?? 'binary'}  ${file.path}`);
  return `### ${headline}\n\nLargest files:\n\n${rows.join('\n')}\n`;
}

function main(): void {
  // GitHub checks out a trial merge of the pull request into its base branch.
  // The merge's first parent is the base, so this shows only what the pull request changes.
  const diffCommand = ['diff', '--numstat', '--find-renames', 'HEAD^1', 'HEAD'];
  const numstat = execFileSync('git', diffCommand, { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 });
  const files = readNumstat(numstat);
  const size = measureSize(files);

  // GitHub turns a printed "::warning" line into a yellow note on the check's page.
  console.log(size.isOverLimit ? `::warning title=Large pull request::${size.headline}` : size.headline);

  // GitHub names these two files; they do not exist when you run the script yourself.
  const { GITHUB_OUTPUT: outputFile, GITHUB_STEP_SUMMARY: summaryFile } = process.env;
  if (outputFile) {
    appendFileSync(outputFile, `over_limit=${size.isOverLimit}\nheadline=${size.headline}\n`);
  }
  if (summaryFile) {
    appendFileSync(summaryFile, writeSummary(size.headline, files));
  }
}

if (import.meta.main) {
  main();
}
