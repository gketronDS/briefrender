// The `cases` command: checks source cases and says what each still needs. It changes nothing.
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { approvalState } from './approval.ts';
import { loadCase } from './load-case.ts';
import type { CaseReport } from './load-case.ts';

export interface CasesIo {
  stdout: { write(text: string): unknown };
  stderr: { write(text: string): unknown };
}

const USAGE_LINE = 'Usage: npm run cases -- <case folder> [<case folder> ...]';
const EXIT_OK = 0;
const EXIT_INVALID = 1;
const EXIT_USAGE = 2;

export async function runCasesCommand(folders: string[], io: CasesIo): Promise<number> {
  if (folders.length === 0 || folders.some((folder) => folder.startsWith('-'))) {
    io.stderr.write(`${USAGE_LINE}\n`);
    return EXIT_USAGE;
  }
  const counts = { invalid: 0, draft: 0, runnable: 0 };
  for (const folder of folders) {
    const report = await loadCase(folder);
    counts[report.status] += 1;
    // A case can quote any source, so nothing from it reaches the terminal unescaped.
    for (const line of reportLines(folder, report)) {
      io.stdout.write(`${printableSentence(line)}\n`);
    }
  }
  io.stdout.write(`${folders.length} case(s): ${counts.runnable} runnable, ${counts.draft} draft, ${counts.invalid} invalid.\n`);
  return counts.invalid === 0 ? EXIT_OK : EXIT_INVALID;
}

function reportLines(folder: string, report: CaseReport): string[] {
  if (report.status === 'invalid') {
    return [`${folder}: invalid`, ...report.problems.map((problem) => `  ${problem}`)];
  }
  const { sourceCase, evidence, stillNeeded, contentSha256 } = report;
  const found = evidence.filter((check) => check.result === 'found').length;
  const seen = evidence.filter((check) => check.result === 'seen_by_person').length;
  const onlyApprovalIsLeft = report.status === 'draft' && stillNeeded.length === 1 && approvalState(sourceCase) !== 'approved';
  return [
    `${sourceCase.id} version ${sourceCase.version}: ${report.status}`,
    `  evidence: ${found} of ${evidence.length} quotes found in the sources${seen === 0 ? '' : `, ${seen} looked up by a person`}`,
    ...stillNeeded.map((need) => `  still needs ${need}`),
    // Not earlier: every answer and every change gives another fingerprint.
    ...(onlyApprovalIsLeft ? [`  fingerprint to approve: ${contentSha256}`] : []),
  ];
}
