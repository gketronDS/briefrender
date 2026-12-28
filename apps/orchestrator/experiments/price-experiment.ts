// What an experiment would cost, worked out without sending anything. The digest stands for this
// price, these cases, this many repeats, this version of the code and the number of approvals used so
// far. So an approval covers one run, and the same command given twice does not pay twice.
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import { defaultPlanSettings } from '../director/plan-settings.ts';
import { previewPlanRun } from '../director/preview.ts';
import { ExperimentError } from './experiment-file.ts';
import type { Experiment, ExperimentCase } from './experiment-file.ts';
import { sha256Of } from './record-files.ts';
import type { RunRecord } from './run-record.ts';

export interface CasePrice {
  caseId: string;
  // What the command itself asks for before it sends anything.
  digest: string;
  maxRequests: number;
  // Of one attempt.
  expectedUsd: number;
  maxUsd: number;
}

export interface ExperimentPrice {
  cases: CasePrice[];
  attempts: number;
  expectedUsd: number;
  maxUsd: number;
  digest: string;
}

export async function priceExperiment(experiment: Experiment, experimentFolder: string, commit: string, variant: RunRecord['variant']): Promise<ExperimentPrice> {
  const cases = await Promise.all(experiment.cases.map(priceCase));
  const total = (read: (price: CasePrice) => number) => cases.reduce((sum, price) => sum + read(price) * experiment.repeats, 0);
  const { experiment_id, question, repeats } = experiment;
  const usedApprovals = (await listApprovals(experimentFolder)).length;
  const covered = { experiment_id, question, repeats, commit, variant, usedApprovals, cases: experiment.cases.map((item, index) => [item.id, item.sha256, cases[index]]) };
  return {
    cases,
    attempts: cases.length * repeats,
    expectedUsd: total((price) => price.expectedUsd),
    maxUsd: total((price) => price.maxUsd),
    digest: sha256Of(JSON.stringify(covered)),
  };
}

async function priceCase({ id, inputFolder }: ExperimentCase): Promise<CasePrice> {
  try {
    const deck = parseDeck(JSON.parse(await readFile(join(inputFolder, 'deck.json'), 'utf8')));
    const { digest, maxRequests, expectedCostUsd, maxCostUsd } = await previewPlanRun(deck, defaultPlanSettings(deck));
    return { caseId: id, digest, maxRequests, expectedUsd: expectedCostUsd, maxUsd: maxCostUsd };
  } catch (error) {
    throw new ExperimentError(`${id} cannot be priced: ${error instanceof Error ? error.message : 'unknown problem'}`);
  }
}

// Written down before the first request, and never removed by the program.
const APPROVALS_FOLDER = 'approvals';

// Fails when the approval was used already, also by a run that started at the same moment.
export async function useApproval(experimentFolder: string, digest: string): Promise<void> {
  const folder = join(experimentFolder, APPROVALS_FOLDER);
  await mkdir(folder, { recursive: true });
  try {
    await writeFile(join(folder, digest), `${new Date().toISOString()}\n`, { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new ExperimentError('This approval was used already. Nothing was sent.');
    }
    throw error;
  }
}

async function listApprovals(experimentFolder: string): Promise<string[]> {
  try {
    return await readdir(join(experimentFolder, APPROVALS_FOLDER));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw error;
  }
}
