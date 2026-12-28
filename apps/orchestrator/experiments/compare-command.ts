// The `compare-runs` command: reads two run records with the reviews beside them and prints their
// comparison.
import { likelyShare } from './checker-quality.ts';
import { compareRuns } from './compare-runs.ts';
import { reportLines } from './comparison-report.ts';
import { readReviews, withReviews } from './person-review.ts';
import type { ReviewedRun } from './person-review.ts';
import { readRunRecord } from './record-files.ts';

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

function reviewLines(variant: string, { disagreements, evaluatorQuality }: ReviewedRun): string[] {
  const evaluators = Object.entries(evaluatorQuality);
  if (evaluators.length === 0) {
    return [`People have not marked anything in the ${variant} run.`];
  }
  const share = (count: number, total: number) => {
    const likely = likelyShare(count, total);
    return likely === null ? `${count} of ${total}` : `${count} of ${total} (probably ${Math.round(likely.lowest * 100)}% to ${Math.round(likely.highest * 100)}%)`;
  };
  return [
    `Against people's marks in the ${variant} run`,
    ...evaluators.map(([name, quality]) => `  ${name}: caught ${share(quality.wrongFlagged, quality.wrong)} failures, stopped ${share(quality.rightFlagged, quality.right)} good ones, left ${quality.notLooked} open`),
    ...disagreements.map((item) => `  ${item.caseId} attempt ${item.attempt}, ${item.claimId}: ${item.evaluator} says ${item.automatic.replace('_', ' ')}, a person says ${item.person.replace('_', ' ')}`),
  ];
}
