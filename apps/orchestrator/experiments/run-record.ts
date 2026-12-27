// The record of one run: one version of Briefrender on one set of cases, several times over. It
// holds what somebody needs to repeat the run and to find out why something failed.
//
// Three things stay apart, each with its own version: the cases (../source-cases), the evaluators
// that mark the results, and this record of what happened. The record names the first two by
// fingerprint and never copies expected facts or source text into itself.
import { z } from 'zod';

const SHA256 = z.string().regex(/^[0-9a-f]{64}$/);
const COMMIT = z.string().regex(/^[0-9a-f]{40}$/);
const name = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/);
const text = z.string().trim().min(1).max(1000);
const amount = z.number().min(0);

// In the order in which Briefrender works. What went wrong is put down to the first step that
// shows it.
export const STEPS = ['read_source', 'pick_evidence', 'plan', 'check_facts', 'render', 'finished_video'] as const;
export type Step = (typeof STEPS)[number];

export const DIMENSIONS = ['factual_accuracy', 'audience_comprehension', 'visual_quality', 'reliability'] as const;
export type Dimension = (typeof DIMENSIONS)[number];

// One claim, or one other thing that a case asks for, in one attempt.
const MarkSchema = z.strictObject({
  // The claim's id in the case.
  id: name,
  // `present`: the claim should be there. `absent`: it should not.
  wanted: z.enum(['present', 'absent']),
  dimension: z.enum(DIMENSIONS),
  capability: name,
  critical: z.boolean(),
  // Whether each step's output holds the claim. A step that is missing here was not recorded.
  found: z.partialRecord(z.enum(STEPS), z.boolean()),
  // `undecided`: the evaluator could not tell, so a person has to.
  outcome: z.enum(['met', 'not_met', 'undecided']),
  evaluator: name,
  why: text.nullable(),
});

// Costs of different kinds are never added up: an estimate and a bill are not the same thing.
const CostsSchema = z.strictObject({
  // From tokens and list prices, for the version being tested.
  model_estimated_usd: amount,
  // What the provider billed. Null when it is not known; 0 when nothing was sent.
  model_paid_usd: amount.nullable(),
  judge_estimated_usd: amount,
  voice_and_render_estimated_usd: amount,
});

const AttemptSchema = z.strictObject({
  case_id: name,
  attempt: z.int().min(1).max(100),
  // `crashed`: Briefrender did not finish, which counts against it.
  // `not_run`: the exam's own fault, such as a reached spending limit. It says nothing either way.
  status: z.enum(['finished', 'crashed', 'not_run']),
  failure: z.strictObject({ step: z.enum(STEPS).nullable(), code: name, message: text }).nullable(),
  marks: z.array(MarkSchema).max(200),
  // Files next to the record: plan, narration, video, prompts and replies, tool calls.
  artifacts: z.array(z.strictObject({ path: text, sha256: SHA256 })).max(200),
  trace_id: name.nullable(),
  tokens: z.strictObject({ input: z.int().min(0), output: z.int().min(0) }),
  costs: CostsSchema,
  seconds: amount,
  retries: z.int().min(0),
});

export const RunRecordSchema = z
  .strictObject({
    schema_version: z.literal(1),
    run_id: z.uuid(),
    // Two runs made to be compared share an experiment.
    experiment_id: z.uuid(),
    variant: z.enum(['baseline', 'candidate']),
    // A rehearsal uses stand-in replies. It shows that the machinery works, never how good a version is.
    kind: z.enum(['rehearsal', 'real']),
    started_at: z.iso.datetime(),
    // Written down before the run, so that nobody picks the question after seeing the answers.
    question: z.strictObject({ text, decides: z.enum(DIMENSIONS), smallest_change_that_matters: z.number().gt(0).lt(1) }),
    version_tested: z.strictObject({
      commit: COMMIT,
      branch: text.nullable(),
      has_uncommitted_changes: z.boolean(),
      prompts: z.array(z.strictObject({ name, version: name, sha256: SHA256 })).max(100),
      models: z.array(z.strictObject({ step: name, provider: name, model: name, settings: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])) })).max(50),
    }),
    exam: z.strictObject({
      harness_commit: COMMIT,
      repeats: z.int().min(1).max(100),
      // Cases of one family come from the same material and count as one.
      cases: z.array(z.strictObject({ id: name, version: z.int().min(1), sha256: SHA256, family: name })).min(1).max(500),
      evaluators: z.array(z.strictObject({ name, version: name, kind: z.enum(['code', 'ai_judge', 'person']), sha256: SHA256 })).min(1).max(50),
    }),
    attempts: z.array(AttemptSchema).max(10_000),
  })
  .superRefine((record, context) => {
    for (const problem of recordProblems(record)) {
      context.addIssue({ code: 'custom', message: problem });
    }
  });

export type RunRecord = z.infer<typeof RunRecordSchema>;
export type Attempt = RunRecord['attempts'][number];
export type Mark = Attempt['marks'][number];

interface RecordParts {
  exam: { repeats: number; cases: { id: string }[]; evaluators: { name: string }[] };
  attempts: { case_id: string; attempt: number; status: string; failure: unknown; marks: { id: string; evaluator: string }[] }[];
}

// Nothing may be left out quietly: a case that vanished from a record would only make it look better.
function recordProblems({ exam, attempts }: RecordParts): string[] {
  const problems: string[] = [];
  const expected = exam.cases.flatMap(({ id }) => Array.from({ length: exam.repeats }, (_, index) => `${id} attempt ${index + 1}`));
  const recorded = attempts.map(({ case_id, attempt }) => `${case_id} attempt ${attempt}`);
  problems.push(...expected.filter((item) => !recorded.includes(item)).map((item) => `${item} is missing`));
  problems.push(...recorded.filter((item, index) => !expected.includes(item) || recorded.indexOf(item) !== index).map((item) => `${item} is not expected, or there twice`));

  const evaluators = new Set(exam.evaluators.map((evaluator) => evaluator.name));
  for (const { case_id, attempt, status, failure, marks } of attempts) {
    const where = `${case_id} attempt ${attempt}`;
    if ((status === 'finished') !== (failure === null)) {
      problems.push(`${where}: only an attempt that did not finish has a failure, and it must have one`);
    }
    if (status === 'finished' && marks.length === 0) {
      problems.push(`${where} finished without a single mark`);
    }
    if (new Set(marks.map((mark) => mark.id)).size !== marks.length) {
      problems.push(`${where} marks one claim twice`);
    }
    problems.push(...marks.filter((mark) => !evaluators.has(mark.evaluator)).map((mark) => `${where}: "${mark.evaluator}" is not one of the evaluators`));
  }
  return problems;
}
