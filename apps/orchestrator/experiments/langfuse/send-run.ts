// Sends the scores of a run, then what Langfuse's view of experiments needs, one request after the
// other. Every id is made from the run, so sending again replaces what is there.
import { z } from 'zod';
import { makeDatasetUnlessThere } from '../../evaluation/push-dataset.ts';
import { LangfuseRequestError, notLangfuse, requestLangfuse, requireField } from '../../gateway/langfuse-request.ts';
import type { LangfuseSettings } from '../../gateway/langfuse-setup.ts';
import { loadTraceFile } from '../../trace-store/langfuse-loader.ts';
import { scoresOfAttempt } from './attempt-scores.ts';
import { caseItem, datasetName, linkRequest } from './experiment-view.ts';
import { hasTrace } from './run-results.ts';
import type { RunCase, RunResults, TracedAttempt } from './run-results.ts';

// The most scores that Langfuse takes in one request, also used for the links.
const BATCH_SIZE = 100;
const PROGRESS_EVERY_MS = 5_000;

export interface SentCounts {
  scores: number;
  cases: number;
  links: number;
}

export interface SendOutcome {
  sent: SentCounts;
  // One sentence, or null when everything arrived.
  problem: string | null;
}

interface AttemptOfCase {
  attempt: TracedAttempt;
  runCase: RunCase;
}

export async function sendRun(results: RunResults, settings: LangfuseSettings, fetchFunction: typeof fetch, onProgress: (line: string) => void): Promise<SendOutcome> {
  const { record } = results;
  const cases = new Map(record.exam.cases.map((runCase) => [runCase.id, runCase]));
  const attempts: AttemptOfCase[] = record.attempts.filter(hasTrace).flatMap((attempt) => {
    const runCase = cases.get(attempt.case_id);
    return runCase === undefined ? [] : [{ attempt, runCase }];
  });
  const sent: SentCounts = { scores: 0, cases: 0, links: 0 };
  let rejectedScores = 0;
  let lastProgressAt = performance.now();
  const showProgress = () => {
    if (performance.now() - lastProgressAt >= PROGRESS_EVERY_MS) {
      lastProgressAt = performance.now();
      onProgress(`Still sending: ${sentLine(sent, record.exam.cases.length, attempts.length)} so far.`);
    }
  };

  try {
    // The scores of a large run would not fit in memory all at once.
    for (const batch of batchesOf(allScores(results, attempts))) {
      const answer = await requestLangfuse('POST', '/api/public/scores', batch, settings, fetchFunction);
      const accepted = acceptedCount(answer, batch.length, settings);
      sent.scores += accepted;
      rejectedScores += batch.length - accepted;
      showProgress();
    }
    const { experiment_id } = record;
    const description = 'The cases of one Briefrender experiment: names and fingerprints only.';
    const dataset = await makeDatasetUnlessThere({ name: datasetName(experiment_id), description }, settings, fetchFunction);
    const datasetId = idOf(dataset, settings);
    for (const runCase of record.exam.cases) {
      const item = caseItem(experiment_id, runCase);
      requireField(await requestLangfuse('POST', '/api/public/dataset-items', item, settings, fetchFunction), 'id', item.id, settings);
      sent.cases += 1;
      showProgress();
    }
    for (const batch of batchesOf(attempts)) {
      await sendLinks(linkRequest(record, datasetId, batch), settings, fetchFunction);
      sent.links += batch.length;
      showProgress();
    }
  } catch (error) {
    if (!(error instanceof LangfuseRequestError)) throw error;
    return { sent, problem: error.message };
  }
  return { sent, problem: rejectedScores === 0 ? null : `The Langfuse server at ${settings.baseUrl} did not take ${rejectedScores} scores.` };
}

export function sentLine({ scores, cases, links }: SentCounts, allCases: number, allLinks: number): string {
  return `${scores} scores, ${cases} of ${allCases} cases and ${links} of ${allLinks} links from an experiment to a trace arrived`;
}

function* allScores(results: RunResults, attempts: AttemptOfCase[]) {
  for (const { attempt, runCase } of attempts) {
    yield* scoresOfAttempt(results, runCase, attempt);
  }
}

function* batchesOf<Item>(items: Iterable<Item>): Generator<Item[]> {
  let batch: Item[] = [];
  for (const item of items) {
    batch.push(item);
    if (batch.length === BATCH_SIZE) {
      yield batch;
      batch = [];
    }
  }
  if (batch.length > 0) {
    yield batch;
  }
}

const AllAcceptedSchema = z.object({ message: z.literal('Accepted') });
const SomeAcceptedSchema = z.object({ accepted: z.int().min(0), rejected: z.int().min(0) });

// The server's reasons for a rejection are not shown: they can quote what was sent.
function acceptedCount(answer: unknown, sentCount: number, { baseUrl }: LangfuseSettings): number {
  if (AllAcceptedSchema.safeParse(answer).success) {
    return sentCount;
  }
  const counts = SomeAcceptedSchema.safeParse(answer);
  if (!counts.success || counts.data.accepted + counts.data.rejected !== sentCount) {
    throw notLangfuse(baseUrl);
  }
  return counts.data.accepted;
}

function idOf(dataset: unknown, { baseUrl }: LangfuseSettings): string {
  const parsed = z.object({ id: z.string().min(1).max(255) }).safeParse(dataset);
  if (!parsed.success) {
    throw notLangfuse(baseUrl);
  }
  return parsed.data.id;
}

async function sendLinks(body: object, settings: LangfuseSettings, fetchFunction: typeof fetch): Promise<void> {
  const outcome = await loadTraceFile(Buffer.from(JSON.stringify(body)), settings, fetchFunction);
  switch (outcome.kind) {
    case 'loaded':
      return;
    case 'rejected':
      throw new LangfuseRequestError(`The Langfuse server at ${settings.baseUrl} did not take the links to the traces (${outcome.reason}).`);
    case 'not-a-trace-file':
      throw new Error('the links are not in the form of a trace file');
    default:
      throw new LangfuseRequestError(outcome.message);
  }
}
