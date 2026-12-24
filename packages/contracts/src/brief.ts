// The Brief contract: facts with their sources, and the slides that use them.
// An agent or a person writes it; the deck writer (apps/media-executor/src/deck-writer)
// turns it into a .pptx. A brief may be hostile, so every object is strict, and every
// string and list has a limit. Limits on what fits on a slide depend on the brand's font
// and are checked by the deck writer, before anything is written.
import { z } from 'zod';
import { findInexactNumbers } from './exact-numbers.ts';

export const BRIEF_SCHEMA_VERSION = 1;
// 200 facts and 20 slides at their longest come to well under half of this.
export const MAX_BRIEF_BYTES = 1_000_000;
export const MAX_CODE_LINES = 12;
export const MAX_CODE_COLUMNS = 80;

export type BriefIssueCode =
  | 'brief_too_large'
  | 'not_json'
  | 'invalid_brief'
  | 'unsupported_characters'
  | 'duplicate_fact_id'
  | 'unknown_fact_id'
  | 'claim_without_fact'
  | 'subtitle_without_title_slide'
  | 'chart_length_mismatch'
  | 'negative_chart_value'
  | 'number_not_exact';

export interface BriefIssue {
  code: BriefIssueCode;
  // One plain sentence that says where the problem is and what is wrong.
  message: string;
}

export type BriefReading = { status: 'valid'; brief: Brief } | { status: 'refused'; issues: BriefIssue[] };

// --- text ----------------------------------------------------------------------

// Characters no text in a brief may hold: control characters (XML forbids most of them,
// and a terminal acts on them), lone surrogates, U+FFFE and U+FFFF (forbidden in XML),
// line and paragraph separators, and the marks that reorder text on screen.
const UNSUPPORTED_CHARACTER = /[\p{Cc}\p{Cs}\ufffe\uffff\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;
// Characters that show nothing or change how their neighbours look: the ones above, and every
// format character (\p{Cf}: direction marks, zero-width spaces and joiners, tags). A brief may
// hold the format characters, because Persian, Hebrew and many emoji need them, but they are
// never printed as they are. On a slide they are refused, because no deck font draws them.
const INVISIBLE_CHARACTERS = /[\p{Cc}\p{Cf}\p{Cs}\ufffe\uffff\u2028\u2029]/gu;
const DRAWS_ALONE = /^[^\p{C}\p{M}\p{Z}]$/u;
const MAX_PRINTED_CHARACTERS = 80;

function codePointName(character: string): string {
  const codePoint = character.codePointAt(0) as number;
  return `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`;
}

// Text taken from a file, safe to show on one line. JSON.stringify adds quotes and escapes
// C0 controls; the other invisible characters, which could hide or reorder text, are escaped here.
export function printable(text: string): string {
  const shortened = text.length > MAX_PRINTED_CHARACTERS ? `${text.slice(0, MAX_PRINTED_CHARACTERS)}…` : text;
  return JSON.stringify(shortened).replace(INVISIBLE_CHARACTERS, (character) => {
    // One escape per UTF-16 unit, as JSON writes a character outside the basic plane.
    const codeUnits = Array.from({ length: character.length }, (_, index) => character.charCodeAt(index));
    return codeUnits.map((codeUnit) => `\\u${codeUnit.toString(16).padStart(4, '0')}`).join('');
  });
}

// 'U+4E2D 中', or the number alone for a character that shows nothing by itself.
export function describeCharacter(character: string): string {
  const name = codePointName(character);
  return DRAWS_ALONE.test(character) ? `${name} ${character}` : name;
}

// `allowLineBreaks` is for code blocks, the only text with more than one line.
function text(maxLength: number, allowLineBreaks = false) {
  return z
    .string()
    .max(maxLength, `at most ${maxLength} characters are allowed`)
    .superRefine((value, context) => {
      // The deck reader drops a shape whose text is only whitespace.
      if (value.trim() === '') {
        context.addIssue({ code: 'custom', message: 'must not be blank' });
      }
      const checked = allowLineBreaks ? value.replaceAll('\n', '') : value;
      const unsupported = UNSUPPORTED_CHARACTER.exec(checked)?.[0];
      if (unsupported !== undefined) {
        const message = `holds the unsupported character ${codePointName(unsupported)}; remove or replace it`;
        context.addIssue({ code: 'custom', message, params: { briefCode: 'unsupported_characters' } });
      }
    });
}

// --- facts -----------------------------------------------------------------------

const factId = z.string().regex(/^f[0-9a-z_]{1,32}$/, 'must be "f" followed by 1 to 32 lower-case letters, digits or "_"');
const commitSha = z.string().regex(/^[0-9a-fA-F]{7,40}$/, 'must be 7 to 40 hexadecimal digits');
const count = z.number().int().min(0);
const lineNumber = z.number().int().min(1);

// A path inside the repository. It is only recorded, never opened, but a later step may
// open it, so it cannot point outside.
function isRepositoryPath(path: string): boolean {
  const isAbsolute = path.startsWith('/') || /^[A-Za-z]:/.test(path);
  return !isAbsolute && !path.includes('\\') && !path.split('/').includes('..');
}

const lineRange = z
  .tuple([lineNumber, lineNumber])
  .refine(([first, last]) => first <= last, 'the first line must not come after the last');

export const FactSourceSchema = z.discriminatedUnion(
  'kind',
  [
    z.strictObject({ kind: z.literal('git_commit'), sha: commitSha, summary: text(300).optional() }),
    z.strictObject({
      kind: z.literal('pull_request'),
      number: z.number().int().min(1),
      state: z.enum(['open', 'merged', 'closed']),
      head_sha: commitSha,
      title: text(300).optional(),
    }),
    z.strictObject({ kind: z.literal('test_run'), command: text(500), passed: count, failed: count, commit: commitSha }),
    z.strictObject({
      kind: z.literal('file'),
      path: text(500).refine(isRepositoryPath, 'must be a relative path with no ".." and no backslash'),
      commit: commitSha.optional(),
      lines: lineRange.optional(),
    }),
    z.strictObject({ kind: z.literal('document'), name: text(300), locator: text(300).optional() }),
    // A person said so; code cannot check it again.
    z.strictObject({ kind: z.literal('statement'), by: text(120) }),
  ],
  { error: 'kind must be git_commit, pull_request, test_run, file, document or statement' },
);

export const FactSchema = z.strictObject({
  id: factId,
  statement: text(300),
  value: z.union([z.number(), text(80)], { error: 'must be a number or a text of at most 80 supported characters' }).optional(),
  source: FactSourceSchema,
});

// --- slides ------------------------------------------------------------------------

// A missing list and an empty list are the same mistake, reported as claim_without_fact.
const factIds = z.array(z.string()).max(20).default([]);
const heading = text(70);
const kicker = text(40).optional();

export const PointSchema = z.strictObject({ text: text(90), fact_ids: factIds });
const points = z.array(PointSchema).min(1).max(3);

export const ChartSchema = z.strictObject({
  categories: z.array(text(30)).min(2).max(6),
  // The upper limit keeps a value's text plain digits (1e21 would read "1e+21").
  values: z.array(z.number().max(1e15)).min(2).max(6),
  unit: text(20).optional(),
  fact_ids: factIds,
});

function codeText() {
  const longestCode = MAX_CODE_LINES * (MAX_CODE_COLUMNS + 1);
  return text(longestCode, true).superRefine((value, context) => {
    const lines = value.split('\n');
    if (lines.length > MAX_CODE_LINES) {
      context.addIssue({ code: 'custom', message: `at most ${MAX_CODE_LINES} lines are allowed` });
    }
    if (lines.some((line) => [...line].length > MAX_CODE_COLUMNS)) {
      context.addIssue({ code: 'custom', message: `at most ${MAX_CODE_COLUMNS} columns are allowed on a line` });
    }
  });
}

export const CodeSchema = z.strictObject({ text: codeText(), language: text(20).optional(), fact_ids: factIds });

export const SlideSchema = z.discriminatedUnion(
  'kind',
  [
    z.strictObject({ kind: z.literal('title'), heading, kicker }),
    z.strictObject({ kind: z.literal('points'), heading, kicker, points }),
    z.strictObject({ kind: z.literal('chart'), heading, kicker, chart: ChartSchema }),
    z.strictObject({ kind: z.literal('code'), heading, kicker, code: CodeSchema }),
    z.strictObject({ kind: z.literal('closing'), heading, points: points.optional() }),
  ],
  { error: 'kind must be title, points, chart, code or closing' },
);

export const BriefSchema = z.strictObject({
  schema_version: z.literal(BRIEF_SCHEMA_VERSION, `must be ${BRIEF_SCHEMA_VERSION}`),
  title: text(120),
  subtitle: text(120).optional(),
  facts: z.array(FactSchema).min(1).max(200),
  slides: z.array(SlideSchema).min(1).max(20),
});

export type FactSource = z.output<typeof FactSourceSchema>;
export type Fact = z.output<typeof FactSchema>;
export type BriefPoint = z.output<typeof PointSchema>;
export type BriefChart = z.output<typeof ChartSchema>;
export type BriefSlide = z.output<typeof SlideSchema>;
export type Brief = z.output<typeof BriefSchema>;

// --- reading -------------------------------------------------------------------------

// The file's bytes to a Brief: size first, then JSON, then the rules of parseBrief, and last
// that no number changed on the way in (which only the text can show).
export function readBrief(bytes: Uint8Array): BriefReading {
  if (bytes.length > MAX_BRIEF_BYTES) {
    return refused({ code: 'brief_too_large', message: `The brief is larger than ${MAX_BRIEF_BYTES / 1_000_000} MB.` });
  }
  let raw: unknown;
  let jsonText: string;
  try {
    jsonText = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    raw = JSON.parse(jsonText);
  } catch {
    return refused({ code: 'not_json', message: 'The brief is not valid JSON text in UTF-8.' });
  }
  const reading = parseBrief(raw);
  const inexactNumbers = reading.status === 'valid' ? findInexactNumbers(jsonText) : [];
  if (inexactNumbers.length === 0) {
    return reading;
  }
  const issues = inexactNumbers.map(({ written, read, changes }): BriefIssue => {
    const shownAsWritten = printable(written).slice(1, -1);
    const problem = changes ? `cannot be kept exactly (it would read ${read})` : 'is too large to be kept reliably';
    const message = `The number ${shownAsWritten} ${problem}; round it, or give a fact's value as text.`;
    return { code: 'number_not_exact', message };
  });
  return { status: 'refused', issues };
}

// Checks the shape first. Only a brief with the right shape is checked for how its slides
// and facts refer to each other.
export function parseBrief(raw: unknown): BriefReading {
  const parsed = BriefSchema.safeParse(raw);
  if (!parsed.success) {
    return { status: 'refused', issues: parsed.error.issues.map(shapeIssue) };
  }
  const brief = parsed.data;
  const issues = [...subtitleIssues(brief), ...duplicateFactIssues(brief.facts), ...slideIssues(brief)];
  return issues.length > 0 ? { status: 'refused', issues } : { status: 'valid', brief };
}

function refused(issue: BriefIssue): BriefReading {
  return { status: 'refused', issues: [issue] };
}

// One plain sentence for one schema problem. zod's own messages never repeat a value from
// the brief, except the names of unknown fields, which are made printable here.
function shapeIssue(issue: z.core.$ZodIssue): BriefIssue {
  const place = issue.path.length === 0 ? 'its top level' : issue.path.join('.');
  let problem = issue.message;
  if (issue.code === 'unrecognized_keys') {
    problem = `unknown field ${printable(issue.keys[0] ?? '')}`;
  }
  const isUnsupportedCharacter = issue.code === 'custom' && issue.params?.briefCode === 'unsupported_characters';
  const code = isUnsupportedCharacter ? 'unsupported_characters' : 'invalid_brief';
  return { code, message: `The brief is not valid at ${place}: ${problem}.` };
}

// The subtitle is shown on the first title slide. Without one it would vanish from the deck.
function subtitleIssues(brief: Brief): BriefIssue[] {
  const hasTitleSlide = brief.slides.some((slide) => slide.kind === 'title');
  if (brief.subtitle === undefined || hasTitleSlide) {
    return [];
  }
  const message = 'The brief has a subtitle but no title slide to show it on; add a title slide or remove the subtitle.';
  return [{ code: 'subtitle_without_title_slide', message }];
}

function duplicateFactIssues(facts: Fact[]): BriefIssue[] {
  const seen = new Set<string>();
  const issues: BriefIssue[] = [];
  for (const fact of facts) {
    if (seen.has(fact.id)) {
      issues.push({ code: 'duplicate_fact_id', message: `Fact id ${printable(fact.id)} is used more than once; give each fact its own id.` });
    }
    seen.add(fact.id);
  }
  return issues;
}

function slideIssues(brief: Brief): BriefIssue[] {
  const knownIds = new Set(brief.facts.map((fact) => fact.id));
  const issues: BriefIssue[] = [];
  for (const [index, slide] of brief.slides.entries()) {
    const slideName = `Slide ${index + 1}`;
    for (const claim of claimsOf(slide)) {
      issues.push(...citationIssues(`${slideName}, ${claim.name}`, claim.factIds, knownIds));
    }
    if (slide.kind === 'chart') {
      issues.push(...chartIssues(`${slideName}, the chart`, slide.chart));
    }
  }
  return issues;
}

// Everything on a slide that must cite a fact. Headings and kickers are not claims here.
function claimsOf(slide: BriefSlide): { name: string; factIds: string[] }[] {
  switch (slide.kind) {
    case 'title':
      return [];
    case 'chart':
      return [{ name: 'the chart', factIds: slide.chart.fact_ids }];
    case 'code':
      return [{ name: 'the code block', factIds: slide.code.fact_ids }];
    case 'points':
    case 'closing':
      return (slide.points ?? []).map((point, index) => ({ name: `point ${index + 1}`, factIds: point.fact_ids }));
  }
}

function citationIssues(place: string, citedIds: string[], knownIds: ReadonlySet<string>): BriefIssue[] {
  if (citedIds.length === 0) {
    return [{ code: 'claim_without_fact', message: `${place} cites no fact; add the id of at least one fact to its fact_ids.` }];
  }
  const unknownIds = citedIds.filter((id) => !knownIds.has(id));
  return unknownIds.map((id) => ({
    code: 'unknown_fact_id',
    message: `${place} cites ${printable(id)}, which is not a fact in the brief.`,
  }));
}

function chartIssues(place: string, chart: BriefChart): BriefIssue[] {
  const issues: BriefIssue[] = [];
  if (chart.categories.length !== chart.values.length) {
    const message = `${place} has ${chart.categories.length} categories but ${chart.values.length} values; give one value per category.`;
    issues.push({ code: 'chart_length_mismatch', message });
  }
  // Bars grow upwards from one baseline, so a negative value has no honest picture.
  const negativeValue = chart.values.find((value) => value < 0);
  if (negativeValue !== undefined) {
    issues.push({ code: 'negative_chart_value', message: `${place} has the negative value ${negativeValue}; only zero and above can be drawn.` });
  }
  return issues;
}
