// The `compare-runs` command: reads two run records with the reviews beside them and prints their
// comparison.
import { compareRuns } from './compare-runs.ts';
import { reportLines } from './comparison-report.ts';
import { readReviews, withReviews } from './person-review.ts';
import type { ReviewedRun } from './person-review.ts';
import { readRunRecord } from './record-files.ts';
import { PERSON } from './run-record.ts';

export interface CommandOutput {
  exitCode: number;
  lines: string[];
}

// 0: compared. 1: refused, with the reasons. 2: wrong command line.
export async function compareCommand(folders: readonly string[]): Promise<CommandOutput> {
  const [baselineFolder, candidateFolder] = folders;
  if (baselineFolder === undefined || candidateFolder === undefined || folders.length !== 2) {
    return { exitCode: 2, lines: ['Usage: npm run compare-runs -- <baseline run folder> <candidate run folder>'] };
  }
  const baseline = await readRun(baselineFolder);
  const candidate = await readRun(candidateFolder);
  if ('message' in baseline || 'message' in candidate) {
    return { exitCode: 1, lines: [baseline, candidate].flatMap((run) => ('message' in run ? [run.message] : [])) };
  }
  const outcome = compareRuns(baseline.record, candidate.record);
  if (outcome.status === 'refused') {
    return { exitCode: 1, lines: ['These runs cannot be compared:', ...outcome.reasons.map((reason) => `  ${reason}`)] };
  }
  return { exitCode: 0, lines: [...reportLines(outcome.comparison), '', ...reviewLines('baseline', baseline), ...reviewLines('candidate', candidate)] };
}

async function readRun(folder: string): Promise<ReviewedRun | { message: string }> {
  const reading = await readRunRecord(folder);
  if (reading.status === 'refused') {
    return reading;
  }
  const reviews = await readReviews(folder, reading.record, reading.sha256);
  return reviews.status === 'refused' ? reviews : withReviews(reading.record, reviews.reviews);
}

function reviewLines(variant: string, { record, disagreements, evaluatorQuality }: ReviewedRun): string[] {
  if (!record.attempts.some((attempt) => attempt.marks.some((mark) => mark.evaluator === PERSON))) {
    return [`People have not marked anything in the ${variant} run.`];
  }
  // Without a range: the repeats of one case are not independent, so it would look too certain.
  const qualityLines = Object.entries(evaluatorQuality).map(
    ([name, { wrong, wrongFlagged, right, rightFlagged, notLooked, cases }]) =>
      `  ${name}: caught ${wrongFlagged} of ${wrong} failures, stopped ${rightFlagged} of ${right} good ones, left ${notLooked} open (from ${cases} ${cases === 1 ? 'case' : 'cases'})`,
  );
  return [
    `Against people's marks in the ${variant} run`,
    ...(qualityLines.length === 0 ? ['  No blind marks, so nothing can be said about how good the evaluators are.'] : qualityLines),
    ...disagreements.map((item) => `  ${item.caseId} attempt ${item.attempt}, ${item.claimId}: ${item.evaluator} says ${item.automatic.replace('_', ' ')}, a person says ${item.person.replace('_', ' ')}`),
  ];
}
