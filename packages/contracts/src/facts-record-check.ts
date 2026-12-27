// The contract of facts-check.json: what the `facts` command found when it compared the facts
// of a brief (kept in deck.json) with a repository's record (repository-evidence.json).
// Not to be confused with fact-check.ts, which is about a plan's narration.
import { z } from 'zod';
import { BoundedTextSchema, BranchNameSchema, MAX_PULL_REQUESTS, OwnerNameSchema, PullRequestNumberSchema, RepositoryNameSchema, SelectionSchema, TimestampSchema } from './repository-evidence.ts';

export const FACTS_RECORD_CHECK_FORMAT = 'briefrender-facts-check/1';

// docs/facts-against-the-record.md explains each with an example.
export const FactOutcomeSchema = z.enum(['agrees', 'differs', 'not_in_record', 'consistent', 'not_compared']);

// What assessDelivery (apps/orchestrator/sources/github) says about a pull request.
const AssessmentSchema = z.enum([
  'delivered_and_checked',
  'delivered_checked_before_merge',
  'delivered_checks_failing',
  'delivered_checks_pending',
  'delivered_checks_unavailable',
  'delivered_unchecked',
  'merged_elsewhere',
  'merged_reach_unknown',
  'in_progress',
  'dropped',
]);

// The kinds of a fact's source, as in brief.ts.
const SourceKindSchema = z.enum(['git_commit', 'pull_request', 'test_run', 'file', 'document', 'statement']);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
// Room for two branch names, or for quoted text in which every character is escaped.
const sentence = z.string().min(1).max(5_000);

export const ComparedFactSchema = z.strictObject({
  fact_id: z.string().max(40),
  source_kind: SourceKindSchema,
  outcome: FactOutcomeSchema,
  reason: sentence,
  // Only for a pull request that the record lists, else null.
  pull_request: z
    .strictObject({
      number: PullRequestNumberSchema,
      assessment: AssessmentSchema,
      sentence,
      // Both titles when the fact gives one and it is not the record's. Titles get edited, so
      // this is a note and never changes the outcome.
      title_difference: z.strictObject({ fact: BoundedTextSchema, record: BoundedTextSchema }).nullable(),
    })
    .nullable(),
  // Only for a git_commit or test_run whose commit the record knows: every pull request with
  // that head or merge commit. Without the sentences, because many can share one commit.
  commit_pull_requests: z.array(z.strictObject({ number: PullRequestNumberSchema, assessment: AssessmentSchema })).max(MAX_PULL_REQUESTS),
});

const count = z.number().int().min(0);

export const OutcomeCountsSchema = z.strictObject({
  facts: count,
  agrees: count,
  differs: count,
  not_in_record: count,
  consistent: count,
  not_compared: count,
  // The part of not_compared that cites a pull request: its commit id is too short.
  pull_request_facts_not_compared: count,
  // Pull requests, not facts: those of a fact that agrees, and those whose commit a fact cites.
  // "Merged" alone would say too much about them.
  merged_not_known_in_default_branch: count,
  delivered_checks_failing: count,
  delivered_checks_pending: count,
  delivered_checks_unavailable: count,
  delivered_unchecked: count,
  delivered_checked_before_merge: count,
  // Facts, whatever their outcome.
  titles_that_differ: count,
});

export const FactsRecordCheckSchema = z
  .strictObject({
    format: z.literal(FACTS_RECORD_CHECK_FORMAT),
    // The two files that were compared.
    fact_record: z.strictObject({ brief_sha256: sha256, deck_sha256: sha256 }),
    evidence: z.strictObject({
      repository: z.strictObject({ host: z.literal('github.com'), owner: OwnerNameSchema, name: RepositoryNameSchema, default_branch: BranchNameSchema }),
      collected_at: TimestampSchema,
      selection: SelectionSchema,
      complete: z.boolean(),
    }),
    facts: z.array(ComparedFactSchema).max(200),
    counts: OutcomeCountsSchema,
  })
  .refine(({ facts }) => new Set(facts.map((fact) => fact.fact_id)).size === facts.length, { path: ['facts'], message: 'must name each fact once' })
  .refine(({ facts, counts }) => haveSameCounts(counts, countOutcomes(facts)), { path: ['counts'], message: 'do not follow from the facts' });

export type FactOutcome = z.output<typeof FactOutcomeSchema>;
export type ComparedFact = z.output<typeof ComparedFactSchema>;
export type OutcomeCounts = z.output<typeof OutcomeCountsSchema>;
export type FactsRecordCheck = z.output<typeof FactsRecordCheckSchema>;

type Assessment = z.output<typeof AssessmentSchema>;

export function countOutcomes(facts: readonly ComparedFact[]): OutcomeCounts {
  const withOutcome = (outcome: FactOutcome) => facts.filter((fact) => fact.outcome === outcome);
  const leanedOn = [
    ...withOutcome('agrees').flatMap((fact) => fact.pull_request ?? []),
    ...facts.flatMap((fact) => fact.commit_pull_requests),
  ];
  // Two facts can lean on the same pull request, so its number is counted once.
  const pullRequestsAssessed = (...assessments: Assessment[]) => {
    return new Set(leanedOn.filter(({ assessment }) => assessments.includes(assessment)).map(({ number }) => number)).size;
  };
  return {
    facts: facts.length,
    agrees: withOutcome('agrees').length,
    differs: withOutcome('differs').length,
    not_in_record: withOutcome('not_in_record').length,
    consistent: withOutcome('consistent').length,
    not_compared: withOutcome('not_compared').length,
    pull_request_facts_not_compared: withOutcome('not_compared').filter((fact) => fact.source_kind === 'pull_request').length,
    merged_not_known_in_default_branch: pullRequestsAssessed('merged_elsewhere', 'merged_reach_unknown'),
    delivered_checks_failing: pullRequestsAssessed('delivered_checks_failing'),
    delivered_checks_pending: pullRequestsAssessed('delivered_checks_pending'),
    delivered_checks_unavailable: pullRequestsAssessed('delivered_checks_unavailable'),
    delivered_unchecked: pullRequestsAssessed('delivered_unchecked'),
    delivered_checked_before_merge: pullRequestsAssessed('delivered_checked_before_merge'),
    titles_that_differ: facts.filter((fact) => fact.pull_request !== null && fact.pull_request.title_difference !== null).length,
  };
}

function haveSameCounts(written: OutcomeCounts, counted: OutcomeCounts): boolean {
  const names = Object.keys(counted) as (keyof OutcomeCounts)[];
  return names.every((name) => written[name] === counted[name]);
}
