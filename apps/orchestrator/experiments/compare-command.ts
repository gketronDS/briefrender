// The `compare-runs` command: reads two run records and prints their comparison.
import { compareRuns } from './compare-runs.ts';
import { reportLines } from './comparison-report.ts';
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
  const baseline = await readRunRecord(baselineFolder);
  const candidate = await readRunRecord(candidateFolder);
  if (baseline.status === 'refused' || candidate.status === 'refused') {
    return { exitCode: 1, lines: [baseline, candidate].flatMap((reading) => (reading.status === 'refused' ? [reading.message] : [])) };
  }
  const outcome = compareRuns(baseline.record, candidate.record);
  if (outcome.status === 'refused') {
    return { exitCode: 1, lines: ['These runs cannot be compared:', ...outcome.reasons.map((reason) => `  ${reason}`)] };
  }
  return { exitCode: 0, lines: reportLines(outcome.comparison) };
}
