// The Brief contract: facts with their sources, and the slides that use them.
// An agent or a person writes it; the deck writer (apps/media-executor/src/deck-writer)
// turns it into a .pptx. A brief may be hostile, so every object is strict, and every
// string and list has a limit. Limits on what fits on a slide depend on the brand's font
// and are checked by the deck writer, before anything is written.
import { z } from 'zod';

export const BRIEF_SCHEMA_VERSION = 1;
// 200 facts and 20 slides at their longest come to well under half of this.
export const MAX_BRIEF_BYTES = 1_000_000;

export type BriefIssueCode =
  | 'brief_too_large'
  | 'not_json'
  | 'invalid_brief'
  | 'unsupported_characters'
  | 'duplicate_fact_id'
  | 'unknown_fact_id'
  | 'claim_without_fact'
  | 'chart_length_mismatch'
  | 'negative_chart_value';

export interface BriefIssue {
  code: BriefIssueCode;
  // One plain sentence that says where the problem is and what is wrong.
  message: string;
}

// --- text ----------------------------------------------------------------------

// Characters no text in a brief may hold: control characters (XML forbids most of them,
// and a terminal acts on them), lone surrogates, U+FFFE and U+FFFF (forbidden in XML),
// line and paragraph separators, and the marks that reorder text on screen.
const UNSUPPORTED_CHARACTER = /[\p{Cc}\p{Cs}\ufffe\uffff\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;
const UNSUPPORTED_CHARACTERS = new RegExp(UNSUPPORTED_CHARACTER, 'gu');
const MAX_PRINTED_CHARACTERS = 80;

function codePointName(character: string): string {
  const codePoint = character.codePointAt(0) as number;
  return `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`;
}

// Text taken from a file, safe to show on one line. JSON.stringify adds quotes and escapes
// C0 controls; the characters it leaves alone but a terminal may act on are escaped here.
export function printable(text: string): string {
  const shortened = text.length > MAX_PRINTED_CHARACTERS ? `${text.slice(0, MAX_PRINTED_CHARACTERS)}…` : text;
  return JSON.stringify(shortened).replace(UNSUPPORTED_CHARACTERS, (character) => {
    const codeUnit = character.charCodeAt(0);
    return `\\u${codeUnit.toString(16).padStart(4, '0')}`;
  });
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

export type FactSource = z.output<typeof FactSourceSchema>;
export type Fact = z.output<typeof FactSchema>;
