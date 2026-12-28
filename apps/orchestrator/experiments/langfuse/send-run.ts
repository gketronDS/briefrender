// Sends the scores of a run, one request after the other. Every id is made from the run, so sending
// again replaces what is there.
import { z } from 'zod';
import { LangfuseRequestError, notLangfuse, requestLangfuse } from '../../gateway/langfuse-request.ts';
import type { LangfuseSettings } from '../../gateway/langfuse-setup.ts';
import { scoresOfAttempt } from './attempt-scores.ts';
import { hasTrace } from './run-results.ts';
import type { RunCase, RunResults, TracedAttempt } from './run-results.ts';

// The most scores that Langfuse takes in one request.
const BATCH_SIZE = 100;
const PROGRESS_EVERY_MS = 5_000;

export interface SendOutcome {
  sentScores: number;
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
  let sentScores = 0;
  let rejectedScores = 0;
  let lastProgressAt = performance.now();

  try {
    // The scores of a large run would not fit in memory all at once.
    for (const batch of batchesOf(allScores(results, attempts))) {
      const answer = await requestLangfuse('POST', '/api/public/scores', batch, settings, fetchFunction);
      const accepted = acceptedCount(answer, batch.length, settings);
      sentScores += accepted;
      rejectedScores += batch.length - accepted;
      if (performance.now() - lastProgressAt >= PROGRESS_EVERY_MS) {
        lastProgressAt = performance.now();
        onProgress(`Still sending: ${sentScores} scores so far.`);
      }
    }
  } catch (error) {
    if (!(error instanceof LangfuseRequestError)) throw error;
    return { sentScores, problem: error.message };
  }
  return { sentScores, problem: rejectedScores === 0 ? null : `The Langfuse server at ${settings.baseUrl} did not take ${rejectedScores} scores.` };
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
