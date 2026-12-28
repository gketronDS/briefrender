// What a person thinks of a run. It is a file of its own beside the record, and never changes the
// record. Where a person decided, their mark counts in a comparison, and every mark on which code
// or a judge said otherwise is counted: that shows how far the evaluators can be trusted.
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { checkerQuality } from './checker-quality.ts';
import type { CheckerQuality } from './checker-quality.ts';
import { PERSON } from './run-record.ts';
import type { Mark, RunRecord } from './run-record.ts';

export const REVIEWS_FOLDER = 'reviews';

const ReviewSchema = z.strictObject({
  schema_version: z.literal(1),
  run_id: z.uuid(),
  // Of record.json, so that a review cannot be moved to other results.
  record_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  // A role or a made-up name. No personal data.
  reviewer: z.string().min(1).max(80),
  reviewed_at: z.iso.datetime(),
  // Whether the person could not see which version it was, nor the other marks.
  was_blind: z.boolean(),
  marks: z
    .array(
      z.strictObject({
        case_id: z.string(),
        attempt: z.int().min(1),
        claim_id: z.string(),
        outcome: z.enum(['met', 'not_met']),
        comment: z.string().max(2000).nullable(),
        // How it should have been. The start of a new test case.
        correction: z.string().max(2000).nullable(),
        video_seconds: z.number().min(0).nullable(),
      }),
    )
    .min(1)
    .max(5000),
});

export type PersonReview = z.infer<typeof ReviewSchema>;
export type ReviewReading = { status: 'read'; reviews: PersonReview[] } | { status: 'refused'; message: string };

export async function readReviews(runFolder: string, record: RunRecord, recordSha256: string): Promise<ReviewReading> {
  const folder = join(runFolder, REVIEWS_FOLDER);
  const files = (await readdir(folder).catch(() => [])).filter((file) => file.endsWith('.json')).toSorted();
  const reviews: PersonReview[] = [];
  for (const file of files) {
    const parsed = ReviewSchema.safeParse(await readJson(join(folder, file)));
    if (!parsed.success) {
      return { status: 'refused', message: `the review ${file} is not valid` };
    }
    if (parsed.data.run_id !== record.run_id || parsed.data.record_sha256 !== recordSha256) {
      return { status: 'refused', message: `the review ${file} is about another run` };
    }
    reviews.push(parsed.data);
  }
  return { status: 'read', reviews };
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

export interface Disagreement {
  caseId: string;
  attempt: number;
  claimId: string;
  evaluator: string;
  automatic: Mark['outcome'];
  person: Mark['outcome'];
}

export interface ReviewedRun {
  // The record with the marks of people put in. Where two people differ, the mark is undecided.
  record: RunRecord;
  disagreements: Disagreement[];
  // How often each evaluator found what people found, over the marks that people looked at.
  evaluatorQuality: Record<string, CheckerQuality>;
}

export function withReviews(record: RunRecord, reviews: readonly PersonReview[]): ReviewedRun | { status: 'refused'; message: string } {
  const reviewed = structuredClone(record);
  const compared: { evaluator: string; automatic: Mark['outcome']; claimId: string; person: Mark['outcome']; caseId: string; attempt: number }[] = [];
  const byMark = new Map<string, PersonReview['marks']>();
  for (const mark of reviews.flatMap((review) => review.marks)) {
    const key = `${mark.case_id} ${mark.attempt} ${mark.claim_id}`;
    byMark.set(key, [...(byMark.get(key) ?? []), mark]);
  }
  for (const attempt of reviewed.attempts) {
    attempt.marks = attempt.marks.map((automatic) => {
      const key = `${attempt.case_id} ${attempt.attempt} ${automatic.id}`;
      const marks = byMark.get(key);
      byMark.delete(key);
      const [first] = marks ?? [];
      if (marks === undefined || first === undefined) {
        return automatic;
      }
      const agree = marks.every((mark) => mark.outcome === first.outcome);
      const person = agree ? first.outcome : 'undecided';
      if (automatic.evaluator !== null) {
        // An opinion decides nothing, but whether people share it is what makes a judge trusted.
        compared.push({ evaluator: automatic.evaluator, automatic: automatic.opinion ?? automatic.outcome, claimId: automatic.id, person, caseId: attempt.case_id, attempt: attempt.attempt });
      }
      return { ...automatic, opinion: null, outcome: person, evaluator: PERSON, why: agree ? first.comment || null : 'the reviewers do not agree' };
    });
  }
  const [unknown] = byMark.keys();
  if (unknown !== undefined) {
    return { status: 'refused', message: `a review marks something that the run does not hold: ${unknown}` };
  }

  const decided = compared.filter((item) => item.person !== 'undecided');
  const disagreements = decided
    .filter(({ automatic, person }) => automatic !== 'undecided' && automatic !== person)
    .map(({ evaluator, automatic, person, caseId, attempt, claimId }) => ({ caseId, attempt, claimId, evaluator, automatic, person }));
  const evaluatorQuality = Object.fromEntries(
    [...new Set(decided.map((item) => item.evaluator))].map((evaluator) => {
      const examples = decided.filter((item) => item.evaluator === evaluator).map(({ automatic, person }) => ({ isWrong: person === 'not_met', answer: ANSWERS[automatic] }));
      return [evaluator, checkerQuality(examples)];
    }),
  );
  return { record: reviewed, disagreements, evaluatorQuality };
}

const ANSWERS = { met: 'not_flagged', not_met: 'flagged', undecided: 'not_looked' } as const;
