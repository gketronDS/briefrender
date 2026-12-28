// Runs every attempt of an experiment, one after another, and writes the record.
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_STAGE_MODELS } from '../director/plan-settings.ts';
import { RELEASED_PROMPTS } from '../director/released-prompts.ts';
import { CLAIM_WORDS_EVALUATOR } from './claim-words.ts';
import { EXPERIMENT_FILE, asksOf } from './experiment-file.ts';
import type { Experiment } from './experiment-file.ts';
import type { ExperimentPrice } from './price-experiment.ts';
import { saveRunRecord, sha256Of } from './record-files.ts';
import { notRun, runAttempt } from './run-attempt.ts';
import type { CommandRunner } from './run-attempt.ts';
import type { Attempt, RunRecord } from './run-record.ts';

export interface CodeVersion {
  commit: string;
  branch: string | null;
  // The changes since the commit, or null when there are none.
  changes: string | null;
}

export interface ExperimentOrder {
  experiment: Experiment;
  experimentFolder: string;
  resultsFolder: string;
  variant: RunRecord['variant'];
  code: CodeVersion;
  // The approved price, or null for a free rehearsal.
  price: ExperimentPrice | null;
  runCommand: CommandRunner;
  // Whether somebody asked to stop. Looked at before each attempt.
  isStopped: () => boolean;
  onAttempt: (attempt: Attempt, done: number, total: number) => void;
}

// A wrong key or a server that is down fails every attempt. So many in a row end the run.
const FAILURES_THAT_END_A_RUN = 3;
const CHANGES_FILE = 'changes.diff';

export async function runExperiment(order: ExperimentOrder): Promise<{ folder: string; record: RunRecord }> {
  const { experiment, experimentFolder, resultsFolder, code, price } = order;
  const runId = randomUUID();
  const runFolder = join(resultsFolder, runId);
  await mkdir(runFolder, { recursive: true });
  // With the words of the claims, for whoever reviews the run.
  await copyFile(join(experimentFolder, EXPERIMENT_FILE), join(runFolder, EXPERIMENT_FILE));
  if (code.changes !== null) {
    await writeFile(join(runFolder, CHANGES_FILE), code.changes);
  }

  const startedAt = new Date().toISOString();
  const attempts = await runAttempts(order, runFolder);
  const record: RunRecord = {
    schema_version: 1,
    run_id: runId,
    experiment_id: experiment.experiment_id,
    variant: order.variant,
    kind: price === null ? 'rehearsal' : 'real',
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    question: experiment.question,
    version_tested: {
      commit: code.commit,
      branch: code.branch,
      uncommitted_changes: code.changes === null ? null : { path: CHANGES_FILE, sha256: sha256Of(code.changes) },
      prompts: promptsInUse(),
      models: price === null ? [{ step: 'plan', provider: 'none', model: 'free-stand-in', settings: {} }] : modelsInUse(),
      components: [],
    },
    exam: {
      harness_commit: code.commit,
      node_version: process.version,
      repeats: experiment.repeats,
      cases: experiment.cases.map((item) => ({
        id: item.id,
        version: item.version,
        sha256: item.sha256,
        family: item.family,
        split: item.split,
        approved: item.approved,
        asks: asksOf(item),
      })),
      evaluators: [{ kind: 'code', ...CLAIM_WORDS_EVALUATOR, sha256: sha256Of(await readFile(new URL('./claim-words.ts', import.meta.url))) }],
    },
    attempts,
  };
  return { folder: await saveRunRecord(resultsFolder, record), record };
}

// All cases once, then all again, so that a run that ends early has seen every case.
async function runAttempts({ experiment, variant, price, runCommand, isStopped, onAttempt }: ExperimentOrder, runFolder: string): Promise<Attempt[]> {
  const attempts: Attempt[] = [];
  const total = experiment.cases.length * experiment.repeats;
  let failuresInARow = 0;
  for (let attempt = 1; attempt <= experiment.repeats; attempt += 1) {
    for (const [index, item] of experiment.cases.entries()) {
      const hasGivenUp = failuresInARow >= FAILURES_THAT_END_A_RUN;
      if (isStopped() || hasGivenUp) {
        attempts.push(notRun(item, attempt, hasGivenUp ? `The ${FAILURES_THAT_END_A_RUN} attempts before it failed.` : 'The run was stopped.'));
        continue;
      }
      const digest = price?.cases[index]?.digest ?? null;
      const result = await runAttempt(runFolder, { item, attempt, digest, experimentId: experiment.experiment_id, variant }, runCommand);
      failuresInARow = result.status === 'crashed' ? failuresInARow + 1 : 0;
      // An attempt that ended because somebody stopped it says nothing about the version.
      attempts.push(result.status === 'crashed' && isStopped() ? { ...result, status: 'not_run' } : result);
      onAttempt(result, attempts.length, total);
    }
  }
  return attempts;
}

// The newest released version of each prompt; a test keeps that list equal to the prompts in use.
function promptsInUse(): RunRecord['version_tested']['prompts'] {
  const newest = new Map(RELEASED_PROMPTS.map((prompt) => [prompt.id, prompt]));
  return [...newest.values()].map(({ id, version, sha256 }) => ({ name: id, version, sha256 }));
}

function modelsInUse(): RunRecord['version_tested']['models'] {
  return Object.entries(DEFAULT_STAGE_MODELS).map(([step, { model, maxTokens }]) => ({ step, provider: 'anthropic', model, settings: { max_tokens: maxTokens } }));
}
