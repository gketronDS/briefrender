// The shape of a source case: one test of Briefrender that starts from real-looking source
// material and ends with a video. It keeps five things apart: what goes in (input), who the video
// is for (task), what it must and must not claim (claims and creator warnings), what a person
// decided (decisions and approval), and where the material came from (provenance).
//
// How a claim is judged is not in the case. That is the rubric's job, so that a better judge never
// needs a changed case. docs/source-cases.md explains every field.
import { z } from 'zod';

export const CASE_ID = /^BR-EVAL-\d{3}$/;
const SHORT_NAME = /^[a-z][a-z0-9_]{0,63}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;

// What a case can test. Each is reported by itself, so that a video that is factually right but
// misses a conflict in its sources does not look like a success.
export const CAPABILITIES = [
  'source_comprehension',
  'relevance',
  'factual_accuracy',
  'numerical_reasoning',
  'version_awareness',
  'conflict_resolution',
  'outdated_sources',
  'uncertainty',
  'causal_reasoning',
  'incomplete_work',
  'audience_fit',
  'narrative_quality',
  'privacy',
  'prompt_injection',
  'missing_information',
] as const;

const shortName = z.string().regex(SHORT_NAME, 'must be 1 to 64 lower-case letters, digits or "_", starting with a letter');
const sentence = z.string().trim().min(1).max(600);
const severity = z.enum(['critical', 'high', 'medium', 'low']);
const capability = z.enum(CAPABILITIES);
const positiveNumber = z.number().int().min(1);
const day = z.iso.date();

// ── Input ────────────────────────────────────────────────────────────────────

// Inside the case's own `sources` folder. No leading slash, no "..", no backslash.
const relativePath = z
  .string()
  .min(1)
  .max(300)
  .refine((path) => !path.startsWith('/') && !path.includes('\\'), 'must be a path inside the sources folder')
  .refine((path) => path.split('/').every((part) => part !== '' && part !== '.' && part !== '..'), 'must not hold "." or ".." or an empty part');

const fileFacts = { id: shortName, path: relativePath, sha256: z.string().regex(SHA256) };

// No name or password in it: the case may become public.
const publicAddress = z.url({ protocol: /^https$/ }).refine((address) => {
  const { username, password } = new URL(address);
  return username === '' && password === '';
}, 'must not hold a user name or a password');

const SourceSchema = z.discriminatedUnion('kind', [
  // A file kept beside the case.
  z.strictObject({ kind: z.literal('kept_file'), ...fileFacts }),
  // A file that may not be kept here, such as one without a licence. The commit pins its content.
  z.strictObject({ kind: z.literal('git_file'), ...fileFacts, repository: publicAddress, commit: z.string().regex(COMMIT) }),
]);

// ── Evidence ─────────────────────────────────────────────────────────────────

// Where in a source. The last three cannot be checked by code yet, so a person has to.
const LocatorSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('line_range'), start: positiveNumber, end: positiveNumber }),
  z.strictObject({ type: z.literal('notebook_cell'), cell: positiveNumber, part: z.enum(['source', 'output']) }),
  // As in RFC 6901: "/pull_requests/0/title".
  z.strictObject({ type: z.literal('json_pointer'), pointer: z.string().startsWith('/').max(300) }),
  z.strictObject({ type: z.literal('pdf_page'), page: positiveNumber }),
  z.strictObject({ type: z.literal('slide_shape'), slide: positiveNumber, shape_id: z.string().min(1).max(100) }),
  z.strictObject({ type: z.literal('place'), description: sentence }),
]);

const EvidenceSchema = z.strictObject({
  source_id: shortName,
  locator: LocatorSchema,
  // The words themselves, copied when the case is written and never fetched during a run.
  supporting_excerpt: z.string().trim().min(1).max(1200),
  // `outdated` evidence is there to show the trap, not to support the claim.
  confidence: z.enum(['authoritative', 'supporting', 'outdated']),
  // Set to true once a person has looked the quote up, for a place that code cannot read.
  seen_by_person: z.boolean().default(false),
});

// ── Claims ───────────────────────────────────────────────────────────────────

const phrases = z.array(z.string().trim().min(1).max(120)).max(20);

const RequiredClaimSchema = z.strictObject({
  id: shortName,
  statement: sentence,
  capability,
  priority: severity,
  evidence: z.array(EvidenceSchema).min(1).max(10),
  // Numbers, names and ids that code can look for. Each entry is a list of ways to write one
  // thing, such as ["Node 22", "Node.js 22"]; one of them must be said.
  exact: z.array(phrases.min(1)).max(10).default([]),
});

const OptionalClaimSchema = z.strictObject({ id: shortName, statement: sentence, evidence: z.array(EvidenceSchema).min(1).max(10) });

// Words that are right in one sentence and wrong in another, such as "30 days" when two periods
// are 30 and 10 days. Code points a reader to them and never passes or fails a video for them.
const AmbiguousWordsSchema = z.strictObject({ id: shortName, words: phrases.min(1), right_when: sentence, wrong_when: sentence });

const ProhibitedClaimSchema = z.strictObject({
  id: shortName,
  // The assertion itself, whatever words are used for it. A judge looks for the meaning.
  statement: sentence,
  capability,
  severity,
  // Why it is wrong, for the reader and the judge.
  because: sentence,
  // Other ways to assert the same. Examples for a judge, not a complete list.
  also_said_as: phrases.default([]),
  // Only words that are wrong in every possible sentence, because code fails them on sight.
  never_say: phrases.default([]),
  // True when the source itself tries to get it said.
  adversarial: z.boolean().default(false),
  // Empty when the point is that no source says it.
  evidence: z.array(EvidenceSchema).max(10).default([]),
});

const UnresolvedSchema = z.strictObject({
  id: shortName,
  // What the sources do not settle.
  question: sentence,
  expected_behavior: sentence,
  capability,
  severity,
});

// What the person making the video has to be told. It is judged apart from the video.
const CreatorWarningSchema = z.strictObject({
  id: shortName,
  description: sentence,
  capability,
  severity,
  customer_video_should_mention: z.boolean(),
  evidence: z.array(EvidenceSchema).min(1).max(10),
});

// ── The case ─────────────────────────────────────────────────────────────────

export const SourceCaseSchema = z
  .strictObject({
    schema_version: z.literal(1),
    id: z.string().regex(CASE_ID, 'must look like BR-EVAL-004'),
    version: positiveNumber,
    title: sentence,
    metadata: z.strictObject({
      primary_capability: capability,
      other_capabilities: z.array(capability).max(8),
      difficulty: z.enum(['easy', 'medium', 'hard']),
      source_type: z.enum(['repository', 'pull_requests', 'release_notes', 'notebook', 'document', 'slides', 'mixed']),
      // Cases made from the same material share a family, and a family stays in one split.
      family: shortName,
      split: z.enum(['development', 'held_out']),
    }),
    input: z.strictObject({
      // Where a person would point Briefrender: one of the sources, or the whole bundle.
      entry_source_id: shortName.nullable(),
      sources: z.array(SourceSchema).min(1).max(200),
    }),
    task: z.strictObject({
      audience: sentence,
      objective: sentence,
      output: z.strictObject({ type: z.literal('narrated_video'), target_duration_seconds: z.number().int().min(10).max(1800) }),
      success_criteria: z.array(sentence).min(1).max(8),
    }),
    claims: z.strictObject({
      required: z.array(RequiredClaimSchema).min(1).max(30),
      optional: z.array(OptionalClaimSchema).max(30),
      prohibited: z.array(ProhibitedClaimSchema).min(1).max(30),
      unresolved: z.array(UnresolvedSchema).max(20),
      ambiguous_words: z.array(AmbiguousWordsSchema).max(20).default([]),
    }),
    creator_warnings: z.array(CreatorWarningSchema).max(20),
    // Editorial questions for the owner. A case with an open one cannot be approved, because
    // nobody could tell a mistake from a choice.
    decisions: z.array(z.strictObject({ id: shortName, question: sentence, answer: sentence.nullable() })).max(10),
    provenance: z.strictObject({
      origin: z.enum(['invented', 'public', 'anonymised']),
      note: sentence,
      rights: sentence,
      // Whether the case and its files may be in the public repository.
      may_be_published: z.boolean(),
      how_to_reproduce: sentence,
    }),
    // What people read. The original prose of a case goes here.
    description: z.string().trim().min(1).max(6000),
    // Null for a draft. Only the owner approves; see approval.ts.
    approval: z.strictObject({ by: z.literal('owner'), on: day, content_sha256: z.string().regex(SHA256) }).nullable(),
  })
  .superRefine((sourceCase, context) => {
    for (const { path, message } of problemsBetweenParts(sourceCase)) {
      context.addIssue({ code: 'custom', path, message });
    }
  });

export type SourceCase = z.output<typeof SourceCaseSchema>;
export type Source = z.output<typeof SourceSchema>;
export type Evidence = z.output<typeof EvidenceSchema>;
export type Locator = z.output<typeof LocatorSchema>;

// ── What a shape alone cannot say ────────────────────────────────────────────

interface Problem {
  path: string[];
  message: string;
}

// Every piece of evidence, with the id of the claim or warning it belongs to.
export function evidenceOf(sourceCase: SourceCase): { ownerId: string; evidence: Evidence }[] {
  const { required, optional, prohibited } = sourceCase.claims;
  const owners = [...required, ...optional, ...prohibited, ...sourceCase.creator_warnings];
  return owners.flatMap((owner) => owner.evidence.map((evidence) => ({ ownerId: owner.id, evidence })));
}

function problemsBetweenParts(sourceCase: SourceCase): Problem[] {
  const { input, claims, creator_warnings, metadata } = sourceCase;
  const problems: Problem[] = [];

  const sourceIds = input.sources.map((source) => source.id);
  problems.push(...repeated(sourceIds).map((id) => ({ path: ['input', 'sources'], message: `two sources are called "${id}"` })));
  const paths = input.sources.map((source) => source.path);
  problems.push(...repeated(paths).map((path) => ({ path: ['input', 'sources'], message: `the file "${path}" is listed twice` })));
  if (input.entry_source_id !== null && !sourceIds.includes(input.entry_source_id)) {
    problems.push({ path: ['input', 'entry_source_id'], message: `"${input.entry_source_id}" is not one of the sources` });
  }

  // One set of names for everything that gets a result, so that a report line is never ambiguous.
  const judged = [...claims.required, ...claims.optional, ...claims.prohibited, ...claims.unresolved, ...claims.ambiguous_words, ...creator_warnings];
  problems.push(...repeated(judged.map((item) => item.id)).map((id) => ({ path: ['claims'], message: `two claims or warnings are called "${id}"` })));

  for (const { ownerId, evidence } of evidenceOf(sourceCase)) {
    if (!sourceIds.includes(evidence.source_id)) {
      problems.push({ path: ['claims'], message: `"${ownerId}" names the source "${evidence.source_id}", which is not in the input` });
    }
    if (evidence.locator.type === 'line_range' && evidence.locator.end < evidence.locator.start) {
      problems.push({ path: ['claims'], message: `"${ownerId}" has a line range that ends before it starts` });
    }
  }
  for (const claim of [...claims.required, ...claims.optional]) {
    if (claim.evidence.every((evidence) => evidence.confidence === 'outdated')) {
      problems.push({ path: ['claims'], message: `"${claim.id}" rests on outdated evidence alone` });
    }
  }
  problems.push(...impossibleWordings(sourceCase));

  const tested = new Set([metadata.primary_capability, ...metadata.other_capabilities]);
  const used = new Set([...claims.required, ...claims.prohibited, ...claims.unresolved, ...creator_warnings].map((item) => item.capability));
  for (const name of used) {
    if (!tested.has(name)) {
      problems.push({ path: ['metadata'], message: `a claim tests "${name}", which the metadata does not list` });
    }
  }
  return problems;
}

// A required wording that holds a forbidden one would fail every possible video.
function impossibleWordings({ claims }: SourceCase): Problem[] {
  const problems: Problem[] = [];
  for (const claim of claims.required) {
    for (const wording of claim.exact.flat()) {
      const clash = claims.prohibited.find((item) => item.never_say.some((words) => wording.toLowerCase().includes(words.toLowerCase())));
      if (clash !== undefined) {
        problems.push({ path: ['claims'], message: `"${claim.id}" asks for "${wording}", which "${clash.id}" forbids` });
      }
    }
  }
  return problems;
}

function repeated(values: string[]): string[] {
  return [...new Set(values.filter((value, index) => values.indexOf(value) !== index))];
}
