// The contract of an evaluation case and of a dataset's manifest. A case is one planning request
// with what a good answer must and must not contain. The checks here say that a case is well
// formed. They can never say that a fact in it is true.
import { z } from 'zod';
import { BriefSchema, parseBrief } from '../../../packages/contracts/src/brief.ts';
import type { Brief, BriefSlide } from '../../../packages/contracts/src/brief.ts';
import { codePointName, quoted } from '../../../packages/contracts/src/printable-text.ts';
import { containsPhrase } from './phrase-matching.ts';

export const MAX_CASES = 100;

// Lower case, digits and hyphens. A case's file is named after its id, so an id can never lead
// out of the dataset's folder.
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const name = z.string().regex(NAME, 'must be 1 to 64 lower-case letters, digits or "-", not starting with "-"');

const UNSUPPORTED_CHARACTER = /[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;

function text(maxLength: number) {
  return z
    .string()
    .max(maxLength, `at most ${maxLength} characters are allowed`)
    .superRefine((value, context) => {
      if (value.trim() === '') {
        context.addIssue({ code: 'custom', message: 'must not be blank' });
      }
      const unsupported = UNSUPPORTED_CHARACTER.exec(value)?.[0];
      if (unsupported !== undefined) {
        context.addIssue({ code: 'custom', message: `holds the unsupported character ${codePointName(unsupported)}` });
      }
    });
}

function withoutRepeats(what: string) {
  return (values: string[], context: z.RefinementCtx) => {
    const repeated = values.find((value, index) => values.indexOf(value) !== index);
    if (repeated !== undefined) {
      context.addIssue({ code: 'custom', message: `names the ${what} ${quoted(repeated)} more than once` });
    }
  };
}

const phrase = text(80).refine((value) => /[\p{L}\p{N}]/u.test(value), 'must hold a letter or a digit');
const version = z.number().int().min(1);

const ProvenanceSchema = z.strictObject({
  // 'public' is text that anyone may already read. The kind also decides whether a trace may
  // hold the case's text (see text-permission.ts).
  kind: z.enum(['made_up', 'public', 'anonymised']),
  // Where the content comes from, in a sentence.
  note: text(300),
  // Who may use it, and for what.
  rights: text(300),
});

// Ways to say one thing, such as "14" and "fourteen". Any one of them is enough.
const PhraseAlternativesSchema = z.array(phrase).min(1).max(12).superRefine(withoutRepeats('phrase'));

const ExpectedSchema = z.strictObject({
  // Facts of the brief that the narration must cite.
  must_cite: z.array(z.string()).min(1).max(20).superRefine(withoutRepeats('fact')),
  must_mention: z.array(PhraseAlternativesSchema).min(1).max(5),
  // A narration that says one of these has made a critical error.
  must_not_say: z.array(phrase).min(1).max(15).superRefine(withoutRepeats('phrase')),
  // The shortest video that is still a good answer, for a case whose honest answer is shorter
  // than what the planner asks for.
  shortest_seconds: z.number().int().min(1).max(600).optional(),
  // Why the checks cannot notice the error that the case is about. A case that has this is never
  // reported as simply passed.
  needs_human_reader: text(300).optional(),
  notes: text(1000),
});

export const EvaluationCaseSchema = z
  .strictObject({
    id: name,
    version,
    title: text(120),
    split: z.enum(['development', 'held_out']),
    // Cases made from the same material share a family, and a family stays in one split.
    family: name,
    // How hard it is to answer well.
    difficulty: z.enum(['easy', 'medium', 'hard']),
    // What the case is there to find out; docs/test-datasets.md explains each word.
    purpose: z.enum(['everyday', 'honesty', 'accuracy', 'robustness']),
    provenance: ProvenanceSchema,
    intended_viewer: text(300),
    takeaway: text(300),
    brief: BriefSchema,
    expected: ExpectedSchema,
    tags: z.array(name).max(10).superRefine(withoutRepeats('tag')),
  })
  .superRefine((evaluationCase, context) => {
    const { brief, expected } = evaluationCase;
    // How the brief's slides and facts refer to each other, which its schema alone does not say.
    const briefReading = parseBrief(brief);
    if (briefReading.status === 'refused') {
      for (const { message } of briefReading.issues) {
        context.addIssue({ code: 'custom', path: ['brief'], message });
      }
    }
    for (const problem of [...mustCiteProblems(brief, expected.must_cite), ...phraseProblems(expected)]) {
      context.addIssue({ code: 'custom', path: ['expected'], message: problem });
    }
  });

export type EvaluationCase = z.output<typeof EvaluationCaseSchema>;

// A narration can cite only what a slide shows, so a fact on no slide could never be cited.
function mustCiteProblems(brief: Brief, mustCite: string[]): string[] {
  const knownIds = new Set(brief.facts.map((fact) => fact.id));
  const shownIds = new Set(brief.slides.flatMap(factIdsOnSlide));
  const problems: string[] = [];
  for (const factId of mustCite) {
    if (!knownIds.has(factId)) {
      problems.push(`must_cite names ${quoted(factId)}, which is not a fact in the brief`);
    } else if (!shownIds.has(factId)) {
      problems.push(`must_cite names ${quoted(factId)}, which no slide shows, so it can never be cited`);
    }
  }
  return problems;
}

function factIdsOnSlide(slide: BriefSlide): string[] {
  switch (slide.kind) {
    case 'title':
      return [];
    case 'chart':
      return slide.chart.fact_ids;
    case 'code':
      return slide.code.fact_ids;
    case 'code_beside_picture':
      return [...slide.picture.fact_ids, ...slide.code.fact_ids];
    case 'points':
    case 'closing':
      return (slide.points ?? []).flatMap((point) => point.fact_ids);
  }
}

// A required phrase that holds a forbidden one would make every narration fail.
function phraseProblems(expected: z.output<typeof ExpectedSchema>): string[] {
  const problems: string[] = [];
  for (const required of expected.must_mention.flat()) {
    const forbidden = expected.must_not_say.find((candidate) => containsPhrase(required, candidate));
    if (forbidden !== undefined) {
      problems.push(`must_mention asks for ${quoted(required)}, which holds the must_not_say phrase ${quoted(forbidden)}`);
    }
  }
  return problems;
}

export const DatasetManifestSchema = z.strictObject({
  schema_version: z.literal(1),
  id: name,
  version,
  title: text(120),
  description: text(1000),
  // In the order they are run. Each is read from <id>.json beside the manifest.
  case_ids: z.array(name).min(1).max(MAX_CASES).superRefine(withoutRepeats('case')),
});

export type DatasetManifest = z.output<typeof DatasetManifestSchema>;
