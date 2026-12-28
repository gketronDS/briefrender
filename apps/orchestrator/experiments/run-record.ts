// The record of one run: one version of Briefrender on one set of cases, several times over. It
// holds what somebody needs to repeat the run and to find out why something failed.
//
// Three things stay apart, each with its own version: the cases (../source-cases), the evaluators
// that mark the results, and this record of what happened. The record names the first two by
// fingerprint and never copies expected facts or source text into itself.
import { z } from 'zod';

const SHA256 = z.string().regex(/^[0-9a-f]{64}$/);
const COMMIT = z.string().regex(/^[0-9a-f]{40}$/);
const name = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,79}$/);
const text = z.string().trim().min(1).max(1000);
const amount = z.number().min(0);
// Inside the run's own folder.
const pathInside = text.refine((path) => !path.startsWith('/') && !path.includes('\\') && !path.split('/').includes('..'), 'must be a path inside the folder of the run');
const modelSettings = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]));

// In the order in which Briefrender works. What went wrong is put down to the first step that
// shows it.
export const STEPS = ['read_source', 'pick_evidence', 'plan', 'check_facts', 'render', 'finished_video'] as const;
export type Step = (typeof STEPS)[number];

export const DIMENSIONS = ['factual_accuracy', 'audience_comprehension', 'visual_quality', 'reliability'] as const;
export type Dimension = (typeof DIMENSIONS)[number];

// What a case asks for: one claim, or one other thing. Copied from the case without its words, so
// that a mark which is missing, or which changed its weight, cannot go unnoticed.
const AskSchema = z.strictObject({
  id: name,
  // `present`: the claim should be there. `absent`: it should not.
  wanted: z.enum(['present', 'absent']),
  dimension: z.enum(DIMENSIONS),
  capability: name,
  critical: z.boolean(),
});

const MarkSchema = z.strictObject({
  // The id of what was asked.
  id: name,
  // Whether each step's output holds the claim. A step that is missing here was not recorded.
  found: z.partialRecord(z.enum(STEPS), z.boolean()),
  // `undecided`: the evaluator could not tell, so a person has to.
  outcome: z.enum(['met', 'not_met', 'undecided']),
  // Null when nothing automatic can judge this, so that a person has to.
  evaluator: name.nullable(),
  // What a judge thinks that may not decide yet. Kept, so that it can be compared with people.
  opinion: z.enum(['met', 'not_met']).nullable(),
  why: text.nullable(),
});

// Costs of different kinds are never added up: an estimate and a bill are not the same thing.
const CostsSchema = z.strictObject({
  // From tokens and list prices, for the version being tested.
  model_estimated_usd: amount,
  // What was counted against the approved maximum: also requests that failed without saying what
  // they used, at their highest possible price. The bill cannot be higher.
  model_at_most_usd: amount,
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
  artifacts: z.array(z.strictObject({ path: pathInside, sha256: SHA256 })).max(200),
  // What the provider says answered, which can be a newer model than the one that was asked for.
  models_that_answered: z.array(name).max(50),
  // The order in which the judge saw the claims. Null without a judge.
  judge_seed: z.int().nullable(),
  trace_id: name.nullable(),
  tokens: z.strictObject({ input: z.int().min(0), output: z.int().min(0) }),
  costs: CostsSchema,
  seconds: amount,
  retries: z.int().min(0),
});

const EvaluatorSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('code'), name, version: name, sha256: SHA256 }),
  z.strictObject({
    kind: z.literal('ai_judge'),
    name,
    version: name,
    // Of the judge's prompt.
    sha256: SHA256,
    provider: name,
    model: name,
    settings: modelSettings,
    // `opinion` until the judge has been shown to agree with people. See claim-judge.ts.
    counts_as: z.enum(['opinion', 'mark']),
  }),
]);

// Written down before the run, so that nobody picks the question that fits the results.
export const QuestionSchema = z.strictObject({
  text,
  decides: z.enum(DIMENSIONS),
  // As a share. At most 20 points: with a larger one, a great loss would pass as "about the same".
  smallest_change_that_matters: z.number().gt(0).max(0.2),
});

// The evaluator of a mark that a person gave: see person-review.ts. It is never in the record
// itself, because the record is written before anybody reads the results.
export const PERSON = 'person';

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
    finished_at: z.iso.datetime(),
    // Written down before the run, so that nobody picks the question after seeing the answers.
    question: QuestionSchema,
    version_tested: z.strictObject({
      commit: COMMIT,
      branch: text.nullable(),
      // Null for a clean commit. With changes, the fingerprint of the diff that is kept in the run's
      // folder: without that file nobody could repeat the run.
      uncommitted_changes: z.strictObject({ path: pathInside, sha256: SHA256 }).nullable(),
      prompts: z.array(z.strictObject({ name, version: name, sha256: SHA256 })).max(100),
      models: z.array(z.strictObject({ step: name, provider: name, model: name, settings: modelSettings })).max(50),
      // Other parts that shape the result, such as the voice and the renderer.
      components: z.array(z.strictObject({ name, version: name })).max(50),
    }),
    exam: z.strictObject({
      // Of the code that runs and marks the exam, not of the version that is tested.
      harness_sha256: SHA256,
      // The file with the words of the claims, when it is kept in the run's folder.
      case_file: z.strictObject({ path: pathInside, sha256: SHA256 }).nullable(),
      node_version: name,
      repeats: z.int().min(1).max(100),
      // Cases of one family come from the same material and count as one.
      // `approved`: a person approved the expected results of this version. A draft may run too, but
      // then the run is a trial and no benchmark.
      cases: z
        .array(z.strictObject({ id: name, version: z.int().min(1), sha256: SHA256, family: name, split: name, approved: z.boolean(), asks: z.array(AskSchema).min(1).max(200) }))
        .min(1)
        .max(500),
      evaluators: z.array(EvaluatorSchema).min(1).max(50),
    }),
    attempts: z.array(AttemptSchema).max(10_000),
  })
  .superRefine((record, context) => {
    const isBackwards = Date.parse(record.finished_at) < Date.parse(record.started_at);
    for (const problem of [...recordProblems(record), ...(isBackwards ? ['the run ended before it began'] : [])]) {
      context.addIssue({ code: 'custom', message: problem });
    }
  });

export type RunRecord = z.infer<typeof RunRecordSchema>;
export type Attempt = RunRecord['attempts'][number];
export type Mark = z.infer<typeof MarkSchema>;
export type Ask = z.infer<typeof AskSchema>;

type RecordParts = Pick<RunRecord, 'version_tested' | 'exam' | 'attempts'>;

// Nothing may be left out quietly: a case or a mark that vanished would only make a version look better.
function recordProblems({ version_tested, exam, attempts }: RecordParts): string[] {
  const expected = exam.cases.flatMap(({ id }) => Array.from({ length: exam.repeats }, (_, index) => `${id} attempt ${index + 1}`));
  const recorded = attempts.map(({ case_id, attempt }) => `${case_id} attempt ${attempt}`);
  const asksOf = new Map(exam.cases.map((item) => [item.id, item.asks]));
  const evaluators = exam.evaluators.map((evaluator) => evaluator.name);
  const opinionOnly = exam.evaluators.filter((evaluator) => evaluator.kind === 'ai_judge' && evaluator.counts_as === 'opinion').map((evaluator) => evaluator.name);
  return [
    ...repeated(exam.cases.map((item) => item.id)).map((id) => `the case ${id} is there twice`),
    ...repeated(evaluators).map((evaluator) => `the evaluator ${evaluator} is there twice`),
    ...(evaluators.includes(PERSON) ? ['what people think belongs in a review beside the record'] : []),
    ...exam.cases.flatMap(({ id, asks }) => repeated(asks.map((ask) => ask.id)).map((ask) => `${id} asks for ${ask} twice`)),
    ...judgesOfThemselves({ version_tested, exam, attempts }),
    ...expected.filter((item) => !recorded.includes(item)).map((item) => `${item} is missing`),
    ...recorded.filter((item) => !expected.includes(item)).map((item) => `${item} is not expected`),
    ...repeated(recorded).map((item) => `${item} is there twice`),
    ...attempts.flatMap((attempt) => attemptProblems(attempt, asksOf.get(attempt.case_id) ?? [], evaluators)),
    ...attempts.flatMap(({ case_id, attempt, marks }) =>
      marks
        .filter((mark) => mark.evaluator !== null && opinionOnly.includes(mark.evaluator) && mark.outcome !== 'undecided')
        .map((mark) => `${case_id} attempt ${attempt}: ${mark.evaluator} gives opinions only, so it may not decide ${mark.id}`),
    ),
  ];
}

function judgesOfThemselves({ version_tested, exam, attempts }: RecordParts): string[] {
  const judges = exam.evaluators.flatMap((evaluator) => (evaluator.kind === 'ai_judge' ? [evaluator.model] : []));
  if (judges.length > 0 && version_tested.models.length === 0) {
    return ['with a judge, the tested models have to be named'];
  }
  // The provider may have used another model than the one that was asked for.
  const tested = [...version_tested.models.map(({ model }) => model), ...attempts.flatMap((attempt) => attempt.models_that_answered)];
  const judging = judges.filter((judge) => tested.some((model) => isSameModel(judge, model)));
  return judging.map((judge) => `${judge} is tested, so it may not judge`);
}

function attemptProblems({ case_id, attempt, status, failure, marks, artifacts }: Attempt, asks: Ask[], evaluators: string[]): string[] {
  const where = `${case_id} attempt ${attempt}`;
  if (status !== 'finished') {
    return [...(failure === null ? [`${where} did not finish and does not say why`] : []), ...(marks.length > 0 ? [`${where} did not finish and has marks`] : [])];
  }
  const askedIds = asks.map((ask) => ask.id);
  const markedIds = marks.map((mark) => mark.id);
  return [
    ...(failure === null ? [] : [`${where} finished and has a failure`]),
    ...(artifacts.length === 0 ? [`${where} finished and keeps no file to look at`] : []),
    ...askedIds.filter((id) => !markedIds.includes(id)).map((id) => `${where} has no mark for ${id}`),
    ...markedIds.filter((id) => !askedIds.includes(id)).map((id) => `${where} has a mark for ${id}, which the case does not ask for`),
    ...repeated(markedIds).map((id) => `${where} marks ${id} twice`),
    ...marks.filter((mark) => mark.outcome !== 'undecided' && mark.evaluator === null).map((mark) => `${where}: nobody is named as the evaluator of ${mark.id}`),
    ...marks.filter((mark) => mark.outcome !== 'undecided' && mark.opinion !== null).map((mark) => `${where}: ${mark.id} is decided and has an opinion too`),
    ...marks.filter((mark) => mark.evaluator !== null && !evaluators.includes(mark.evaluator)).map((mark) => `${where}: "${mark.evaluator}" is not one of the evaluators`),
    ...marks.filter((mark) => contradictsVideo(mark, asks)).map((mark) => `${where}: the mark for ${mark.id} contradicts what was found in the finished video`),
  ];
}

function contradictsVideo(mark: Mark, asks: Ask[]): boolean {
  const ask = asks.find((item) => item.id === mark.id);
  const found = mark.found.finished_video;
  if (ask === undefined || found === undefined || mark.outcome === 'undecided') {
    return false;
  }
  return (found === (ask.wanted === 'present')) !== (mark.outcome === 'met');
}

function repeated(items: readonly string[]): string[] {
  return [...new Set(items.filter((item, index) => items.indexOf(item) !== index))];
}

// One model goes by several names: with its provider in front, or with a date or a revision behind.
export function isSameModel(first: string, second: string): boolean {
  return plainModelName(first) === plainModelName(second);
}

function plainModelName(model: string): string {
  const withoutProvider = model.toLowerCase().split('/').at(-1)!.replace(/^(?:[a-z]+\.)+/, '');
  return withoutProvider.replace(/:.*$/, '').replace(/-v\d+$/, '').replace(/-(?:\d{8}|\d{4}-\d{2}-\d{2}|latest)$/, '');
}
