// The `experiment` command: price an experiment, run it, ask a person about the results, show them.
import { join } from 'node:path';
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { dollarsRoundedUp } from '../gateway/usage-ledger.ts';
import { ExperimentError, readExperiment } from './experiment-file.ts';
import type { Experiment } from './experiment-file.ts';
import { readReviews, withReviews } from './person-review.ts';
import { priceExperiment } from './price-experiment.ts';
import type { ExperimentPrice } from './price-experiment.ts';
import { readRunRecord } from './record-files.ts';
import { reviewRun } from './review-run.ts';
import type { Conversation } from './review-run.ts';
import type { CommandRunner } from './run-attempt.ts';
import { runExperiment } from './run-experiment.ts';
import type { CodeVersion } from './run-experiment.ts';
import type { Attempt, RunRecord } from './run-record.ts';
import { markLines, summaryLines } from './show-run.ts';

export const EXPERIMENT_USAGE = [
  'Usage: npm run experiment -- price <experiment folder> [--candidate]',
  '       npm run experiment -- run <experiment folder> (--stand-in | --confirm-cost <digest>) [--candidate]',
  '       npm run experiment -- review <run folder> [--reviewer <name>]',
  '       npm run experiment -- show <run folder>',
  '       npm run experiment -- langfuse <run folder>',
];

export interface ExperimentEnvironment {
  // Without the runs and approvals of this experiment, which are no part of the code.
  readCode(experimentFolder: string): Promise<CodeVersion>;
  // Why the commands would refuse a paid run here, such as a missing key. Null when they would not.
  paidRunRefusal(): Promise<string | null>;
  // Whether the commands will send traces to Langfuse.
  isTraced(): Promise<boolean>;
  runCommand: CommandRunner;
  isStopped: () => boolean;
  conversation: Conversation;
}

const RUNS_FOLDER = 'runs';

// 0: done. 1: refused, or an attempt did not finish. 2: wrong command line.
export async function experimentCommand(argv: readonly string[], environment: ExperimentEnvironment): Promise<number> {
  const { say } = environment.conversation;
  const [task, folder, ...flags] = argv;
  try {
    if (folder !== undefined && folder !== '' && !folder.startsWith('-')) {
      if (task === 'run') {
        const how = readRunFlags(flags);
        if (how !== null) {
          return await run(folder, how, environment);
        }
      }
      if (task === 'price' && (flags.length === 0 || (flags.length === 1 && flags[0] === '--candidate'))) {
        return await showPrice(folder, flags.length === 0 ? 'baseline' : 'candidate', environment);
      }
      const reviewer = flags.length === 0 ? 'owner' : flags.length === 2 && flags[0] === '--reviewer' ? flags[1] : undefined;
      if (task === 'review' && reviewer !== undefined && reviewer !== '') {
        const { isDone, message } = await reviewRun(folder, reviewer, environment.conversation);
        say(message);
        return isDone ? 0 : 1;
      }
      if (task === 'show' && flags.length === 0) {
        return await show(folder, say);
      }
    }
  } catch (error) {
    if (error instanceof ExperimentError) {
      say(printableSentence(error.message));
      return 1;
    }
    throw error;
  }
  EXPERIMENT_USAGE.forEach(say);
  return 2;
}

interface HowToRun {
  // Null for a free rehearsal.
  digest: string | null;
  variant: RunRecord['variant'];
}

function readRunFlags(flags: string[]): HowToRun | null {
  const variant = flags.includes('--candidate') ? 'candidate' : 'baseline';
  const [mode, digest, ...others] = flags.filter((flag) => flag !== '--candidate');
  if (mode === '--stand-in' && digest === undefined) {
    return { digest: null, variant };
  }
  return mode === '--confirm-cost' && digest !== undefined && others.length === 0 ? { digest, variant } : null;
}

async function showPrice(folder: string, variant: RunRecord['variant'], { readCode, isTraced, conversation }: ExperimentEnvironment): Promise<number> {
  const experiment = await readExperiment(folder);
  const code = await readCode(folder);
  const price = await priceExperiment(experiment, folder, code.commit, variant);
  priceLines(experiment, price, folder, variant).forEach(conversation.say);
  if (!(await isTraced())) {
    conversation.say('Langfuse is not set up here, or tracking is off, so this run would not be seen there. That cannot be added later. The record is written either way.');
  }
  if (code.changes !== null) {
    conversation.say('This version has changes that are not committed. A paid run is refused until they are committed or gone.');
  }
  return 0;
}

function priceLines({ question, repeats, cases }: Experiment, price: ExperimentPrice, folder: string, variant: RunRecord['variant']): string[] {
  const drafts = cases.filter((item) => !item.approved).length;
  return [
    'Price of this experiment. Nothing has been sent.',
    `Question: ${printableSentence(question.text)}`,
    ...price.cases.map((item) => `  ${item.caseId}: about ${dollarsRoundedUp(item.expectedUsd * repeats)}, at most ${dollarsRoundedUp(item.maxUsd * repeats)} for ${repeats} attempts of up to ${item.maxRequests} requests`),
    `Total: about ${dollarsRoundedUp(price.expectedUsd)}, at most ${dollarsRoundedUp(price.maxUsd)}, for ${price.attempts} attempts`,
    ...(drafts === 0 ? [] : [`${drafts} of ${cases.length} cases are drafts, so this is a trial and no benchmark.`]),
    'The requests are sent at once, at the full price. Message Batches would cost half, but the commands cannot use them yet.',
    `To run it: npm run experiment -- run '${folder.replaceAll("'", "'\\''")}' --confirm-cost ${price.digest}${variant === 'candidate' ? ' --candidate' : ''}`,
  ];
}

async function run(folder: string, { digest, variant }: HowToRun, environment: ExperimentEnvironment): Promise<number> {
  const { say } = environment.conversation;
  const experiment = await readExperiment(folder);
  const code = await environment.readCode(folder);
  const price = digest === null ? null : await priceExperiment(experiment, folder, code.commit, variant);
  if (price !== null && code.changes !== null) {
    say('This version has changes that are not committed, so nobody could repeat the run. Nothing was sent.');
    return 1;
  }
  if (price !== null && digest !== price.digest) {
    say('The approved price does not belong to this experiment as it is now, or it was used already. Nothing was sent. Look at the price again.');
    return 1;
  }
  const refusal = price === null ? null : await environment.paidRunRefusal();
  if (refusal !== null) {
    say(refusal);
    return 1;
  }
  const { folder: runFolder, record } = await runExperiment({
    experiment,
    experimentFolder: folder,
    resultsFolder: join(folder, RUNS_FOLDER),
    variant,
    code,
    readCode: () => environment.readCode(folder),
    price,
    runCommand: environment.runCommand,
    isStopped: environment.isStopped,
    onAttempt: (attempt, done, total) => say(progressLine(attempt, done, total)),
  });
  [
    '',
    ...summaryLines(record),
    '',
    `Saved in ${printableSentence(runFolder)}`,
    // The report shows what the evaluators think, so it comes second.
    'Next: `review` this folder, and only then `show` it.',
  ].forEach(say);
  return record.attempts.every((attempt) => attempt.status === 'finished') ? 0 : 1;
}

function progressLine({ case_id, attempt, status, costs }: Attempt, done: number, total: number): string {
  const { model_estimated_usd: estimated, model_at_most_usd: atMost } = costs;
  const range = atMost > estimated ? `, at most $${atMost.toFixed(4)}` : '';
  return `${done} of ${total}: ${case_id} attempt ${attempt} ${status}, $${estimated.toFixed(4)}${range}`;
}

async function show(folder: string, say: (line: string) => void): Promise<number> {
  const reading = await readRunRecord(folder);
  if (reading.status === 'refused') {
    say(reading.message);
    return 1;
  }
  const reviews = await readReviews(folder, reading.record, reading.sha256);
  const reviewed = reviews.status === 'refused' ? reviews : withReviews(reading.record, reviews.reviews);
  if ('message' in reviewed) {
    say(reviewed.message);
    return 1;
  }
  [...summaryLines(reviewed.record), '', ...markLines(reviewed.record)].forEach(say);
  return 0;
}
