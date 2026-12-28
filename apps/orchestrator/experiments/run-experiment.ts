// Runs every attempt of an experiment, one after another, and writes the record.
import { randomUUID } from 'node:crypto';
import { appendFile, copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { RELEASED_PROMPTS } from '../director/released-prompts.ts';
import { CLAIM_WORDS_EVALUATOR } from './claim-words.ts';
import { EXPERIMENT_FILE, ExperimentError, asksOf } from './experiment-file.ts';
import type { Experiment } from './experiment-file.ts';
import { useApproval } from './price-experiment.ts';
import type { ExperimentPrice } from './price-experiment.ts';
import { saveRunRecord, sha256Of } from './record-files.ts';
import { notRun, runAttempt } from './run-attempt.ts';
import type { CommandRunner } from './run-attempt.ts';
import { RunRecordSchema } from './run-record.ts';
import type { Attempt, RunRecord } from './run-record.ts';
import { COMMAND_FACTS } from './tried-commands.ts';
import type { CommandName } from './tried-commands.ts';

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
  // Read again after each attempt, because each one starts whatever code is there by then.
  code: CodeVersion;
  readCode(): Promise<CodeVersion>;
  // The approved price, or null for a free rehearsal.
  price: ExperimentPrice | null;
  runCommand: CommandRunner;
  // Whether somebody asked to stop.
  isStopped: () => boolean;
  onAttempt: (attempt: Attempt, done: number, total: number) => void;
}

// A wrong key or a server that is down fails every attempt. So many in a row end the run.
const FAILURES_THAT_END_A_RUN = 3;
const CHANGES_FILE = 'changes.diff';
const ATTEMPTS_FILE = 'attempts.jsonl';

export async function runExperiment(order: ExperimentOrder): Promise<{ folder: string; record: RunRecord }> {
  const { experiment, experimentFolder, resultsFolder, code, price } = order;
  const facts: RunFacts = {
    runId: randomUUID(),
    startedAt: new Date().toISOString(),
    harnessSha256: await harnessFingerprint(),
    evaluatorSha256: sha256Of(await readFile(new URL('./claim-words.ts', import.meta.url))),
    caseFileSha256: sha256Of(await readFile(join(experimentFolder, EXPERIMENT_FILE))),
  };
  refuseWhatCannotBeRecorded(order, facts);

  const runFolder = join(resultsFolder, facts.runId);
  await mkdir(runFolder, { recursive: true });
  // With the words of the claims, for whoever reviews the run.
  await copyFile(join(experimentFolder, EXPERIMENT_FILE), join(runFolder, EXPERIMENT_FILE));
  if (code.changes !== null) {
    await writeFile(join(runFolder, CHANGES_FILE), code.changes);
  }
  if (price !== null) {
    await useApproval(experimentFolder, price.digest);
  }

  const attempts = await runAttempts(order, runFolder);
  const record = recordOf(order, facts, attempts);
  return { folder: await saveRunRecord(resultsFolder, record), record };
}

// A record that turns out not to be valid after the last attempt would lose what was paid for. So
// one without results is tried first.
function refuseWhatCannotBeRecorded(order: ExperimentOrder, facts: RunFacts): void {
  const { cases, repeats } = order.experiment;
  const attempts = cases.flatMap((item) => Array.from({ length: repeats }, (_, index) => notRun(item.id, index + 1, 'not started')));
  const parsed = RunRecordSchema.safeParse(recordOf(order, facts, attempts));
  if (!parsed.success) {
    throw new ExperimentError(`This experiment could not be recorded, so nothing was started: ${parsed.error.issues[0]?.message}`);
  }
}

// All cases once, then all again, so that a run that ends early has seen every case.
async function runAttempts(order: ExperimentOrder, runFolder: string): Promise<Attempt[]> {
  const { experiment, variant, price, runCommand, isStopped, onAttempt } = order;
  const attempts: Attempt[] = [];
  const total = experiment.cases.length * experiment.repeats;
  let failuresInARow = 0;
  let whyStopped: string | null = null;
  for (let attempt = 1; attempt <= experiment.repeats; attempt += 1) {
    for (const [index, item] of experiment.cases.entries()) {
      whyStopped ??= isStopped() ? 'The run was stopped.' : null;
      if (whyStopped !== null) {
        attempts.push(notRun(item.id, attempt, whyStopped));
        continue;
      }
      const casePrice = price === null ? null : price.cases[index]!;
      let result = await runAttempt(runFolder, { item, attempt, price: casePrice, experimentId: experiment.experiment_id, variant, isStopped }, runCommand);
      if (result.status === 'crashed' && isStopped()) {
        // An attempt that ended because somebody stopped it says nothing about the version.
        result = { ...result, status: 'not_run' };
      }
      const now = await order.readCode().catch(() => null);
      if (now === null) {
        // Nothing shows that the code changed, so what was paid for still counts.
        whyStopped = 'Git could not say whether the code is still the same.';
      } else if (!isSameCode(now, order.code)) {
        whyStopped = 'The code changed during the run.';
        result = { ...result, status: 'not_run', marks: [], failure: { step: null, code: 'code_changed', message: whyStopped } };
      }
      failuresInARow = result.status === 'finished' ? 0 : failuresInARow + 1;
      if (failuresInARow >= FAILURES_THAT_END_A_RUN) {
        whyStopped ??= `The ${FAILURES_THAT_END_A_RUN} attempts before it failed.`;
      }
      attempts.push(result);
      // In case the program is killed before it can write the record.
      await appendFile(join(runFolder, ATTEMPTS_FILE), `${JSON.stringify(result)}\n`).catch(() => {});
      onAttempt(result, attempts.length, total);
    }
  }
  return attempts;
}

function isSameCode(first: CodeVersion, second: CodeVersion): boolean {
  return first.commit === second.commit && first.changes === second.changes;
}

// ── The record ───────────────────────────────────────────────────────────────

interface RunFacts {
  runId: string;
  startedAt: string;
  harnessSha256: string;
  evaluatorSha256: string;
  caseFileSha256: string;
}

function recordOf({ experiment, variant, code, price }: ExperimentOrder, facts: RunFacts, attempts: Attempt[]): RunRecord {
  return {
    schema_version: 1,
    run_id: facts.runId,
    experiment_id: experiment.experiment_id,
    variant,
    kind: price === null ? 'rehearsal' : 'real',
    started_at: facts.startedAt,
    finished_at: new Date().toISOString(),
    question: experiment.question,
    version_tested: {
      commit: code.commit,
      branch: code.branch,
      uncommitted_changes: code.changes === null ? null : { path: CHANGES_FILE, sha256: sha256Of(code.changes) },
      prompts: promptsInUse(experiment),
      models: price === null ? standInsInUse(experiment) : modelsInUse(experiment),
      components: [],
    },
    exam: {
      harness_sha256: facts.harnessSha256,
      case_file: { path: EXPERIMENT_FILE, sha256: facts.caseFileSha256 },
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
      evaluators: [{ kind: 'code', ...CLAIM_WORDS_EVALUATOR, sha256: facts.evaluatorSha256 }],
    },
    attempts,
  };
}

// Of the files in this folder. Two versions of Briefrender can be compared as long as the code that
// examines them is the same, whatever else changed between their commits.
async function harnessFingerprint(): Promise<string> {
  const folder = new URL('./', import.meta.url);
  const files = (await readdir(folder)).filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts')).toSorted();
  const contents = await Promise.all(files.map(async (file) => [file, sha256Of(await readFile(new URL(file, folder)))]));
  return sha256Of(JSON.stringify(contents));
}

function commandsOf(experiment: Experiment): CommandName[] {
  return [...new Set(experiment.cases.map((item) => item.command.name))];
}

// The newest released version of each prompt; a test keeps that list equal to the prompts in use.
function promptsInUse(experiment: Experiment): RunRecord['version_tested']['prompts'] {
  const prefixes = commandsOf(experiment).flatMap((command) => COMMAND_FACTS[command].promptPrefixes);
  const newest = new Map(RELEASED_PROMPTS.map((prompt) => [prompt.id, prompt]));
  const used = [...newest.values()].filter(({ id }) => prefixes.some((prefix) => id.startsWith(prefix)));
  return used.map(({ id, version, sha256 }) => ({ name: id, version, sha256 }));
}

function modelsInUse(experiment: Experiment): RunRecord['version_tested']['models'] {
  return commandsOf(experiment).flatMap((command) =>
    Object.entries(COMMAND_FACTS[command].models()).map(([stage, { model, maxTokens }]) => ({
      step: `${command}.${stage}`,
      provider: 'anthropic',
      model,
      settings: { max_tokens: maxTokens },
    })),
  );
}

function standInsInUse(experiment: Experiment): RunRecord['version_tested']['models'] {
  return commandsOf(experiment).map((command) => ({ step: command, provider: 'none', model: 'free-stand-in', settings: {} }));
}
