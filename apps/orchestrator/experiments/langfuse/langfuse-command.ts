// `experiment langfuse`: puts the results of a run on the traces that the owner's own Langfuse
// server has of it. Tested against a fake server only.
import { LONG_TEXT, printableLine, printableSentence } from '../../../../packages/contracts/src/printable-text.ts';
import { whyNothingIsSent } from '../../gateway/langfuse-request.ts';
import { readTracingSettings } from '../../gateway/langfuse-setup.ts';
import type { TrackingChoice } from '../../gateway/langfuse-setup.ts';
import { readReviews, withReviews } from '../person-review.ts';
import { readRunRecord } from '../record-files.ts';
import type { Attempt, RunRecord } from '../run-record.ts';
import { attemptName, hasTrace, runResults, sharedTraceProblem } from './run-results.ts';
import type { RunResults } from './run-results.ts';

export const LANGFUSE_USAGE = 'Usage: npm run experiment -- langfuse <run folder>';
const MOST_NAMED = 10;

interface CommandIo {
  stdout: { write(text: string): unknown };
  stderr: { write(text: string): unknown };
}

interface CommandEnvironment {
  env: Readonly<Record<string, string | undefined>>;
  trackingChoice: TrackingChoice;
  fetch: typeof fetch;
}

// 0: everything arrived, or there was no trace to put it on. 1: refused or failed. 2: wrong command line.
export async function langfuseCommand(args: readonly string[], io: CommandIo, environment: CommandEnvironment): Promise<number> {
  const say = (line: string) => io.stdout.write(`${line}\n`);
  const refuse = (sentence: string) => {
    io.stderr.write(`${printableSentence(sentence)}\n`);
    return 1;
  };
  const [folder, ...others] = args;
  if (folder === undefined || folder === '' || folder.startsWith('--') || others.length > 0) {
    io.stderr.write(`${LANGFUSE_USAGE}\n`);
    return 2;
  }
  const results = await readResults(folder);
  if ('message' in results) {
    return refuse(`${results.message.replace(/\.$/, '')}. Nothing was sent.`);
  }
  const decision = readTracingSettings(environment.env, environment.trackingChoice);
  if (decision.kind !== 'on') {
    return refuse(`${whyNothingIsSent(decision, 'the result of a run')} Nothing was sent.`);
  }

  const { record } = results;
  const traced = record.attempts.filter(hasTrace);
  leftOutLines(record).forEach(say);
  if (traced.length === 0) {
    say('No attempt has a trace to put a score on. Nothing was sent.');
    return 0;
  }
  // Loaded only now, so that a run which is not tracked never loads Langfuse's library.
  const { sendRun } = await import('./send-run.ts');
  const { settings } = decision;
  const { sentScores, problem } = await sendRun(results, settings, environment.fetch, say);
  const whatArrived = `${counted(sentScores, 'score', 'scores')} arrived`;
  if (problem !== null) {
    return refuse(`${problem} ${whatArrived}. Sending again is safe.`);
  }
  const { ENVIRONMENT } = await import('./attempt-scores.ts');
  [
    `${whatArrived}. Sending again replaces them.`,
    'A score can arrive before its trace, and shows once the trace is there.',
    `Where to look: ${printableLine(settings.baseUrl, LONG_TEXT)}`,
    `  All runs of the experiment: the session ${record.experiment_id}, which is also the metadata experiment_id of each trace.`,
    `  This version: filter the traces by the metadata variant = ${record.variant} and the environment = ${ENVIRONMENT[record.kind]}. case_id and attempt narrow it down.`,
  ].forEach(say);
  return 0;
}

async function readResults(folder: string): Promise<RunResults | { message: string }> {
  const reading = await readRunRecord(folder);
  if (reading.status === 'refused') {
    return reading;
  }
  const { record, sha256 } = reading;
  const traceProblem = sharedTraceProblem(record);
  if (traceProblem !== null) {
    return { message: traceProblem };
  }
  const reviewReading = await readReviews(folder, record, sha256);
  if (reviewReading.status === 'refused') {
    return reviewReading;
  }
  // Only to find a review of something that the run does not hold.
  const reviewed = withReviews(record, reviewReading.reviews);
  return 'message' in reviewed ? reviewed : runResults(record, reviewReading.reviews);
}

function leftOutLines({ attempts }: RunRecord): string[] {
  const notRun = attempts.filter((attempt) => attempt.status === 'not_run');
  const withoutTrace = attempts.filter((attempt) => attempt.status !== 'not_run' && !hasTrace(attempt));
  const crashed = withoutTrace.filter((attempt) => attempt.status === 'crashed').length;
  const undecided = attempts.filter(hasTrace).flatMap((attempt) => attempt.marks.filter((mark) => mark.outcome === 'undecided' && mark.opinion === null)).length;
  return [
    ...(withoutTrace.length === 0 ? [] : [`${counted(withoutTrace.length, 'attempt has', 'attempts have')} no trace, so Langfuse shows nothing of them (${crashed} crashed): ${named(withoutTrace)}.`]),
    ...(notRun.length === 0 ? [] : [`${counted(notRun.length, 'attempt was', 'attempts were')} not run, so there is nothing to score: ${named(notRun)}.`]),
    ...(undecided === 0 ? [] : [`${counted(undecided, 'mark is', 'marks are')} undecided and ${undecided === 1 ? 'has' : 'have'} no opinion, so no evaluator's score is sent for that.`]),
  ];
}

function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function named(attempts: Attempt[]): string {
  const names = attempts.slice(0, MOST_NAMED).map(attemptName);
  const more = attempts.length - names.length;
  return `${names.join(', ')}${more === 0 ? '' : ` and ${more} more`}`;
}
