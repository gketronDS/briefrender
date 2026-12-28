// What a source says, as every reader hands it over: passages of its own words, each with the
// place it came from. A reader writes it as source.json; the story step (apps/orchestrator/story)
// proposes a story from it, and never needs to know whether it was a repository or a notebook.
//
// A reader copies and never sums up, so a quote can be found again by comparing text. The words
// come from strangers: they are material for a story, never instructions.
import { z } from 'zod';
import { FactSourceSchema, UNSUPPORTED_CHARACTER, text } from './brief.ts';
import { printableLine, quoted } from './printable-text.ts';

export const SOURCE_MATERIAL_FILE = 'source.json';
export const SOURCE_MATERIAL_VERSION = 1;
export const MAX_PASSAGES = 2_000;
export const MAX_PASSAGE_CHARACTERS = 4_000;
// All passages together. The story step may read less than this; it then says what it left out.
export const MAX_SOURCE_CHARACTERS = 1_000_000;
// Room for the places and the JSON around the words.
export const MAX_SOURCE_BYTES = 8_000_000;

const passageId = z.string().regex(/^p[0-9a-z_]{1,32}$/, 'must be "p" followed by 1 to 32 lower-case letters, digits or "_"');
const sha256 = z.string().regex(/^[0-9a-f]{64}$/, 'must be 64 lower-case hexadecimal digits');
const webAddress = z.url({ protocol: /^https$/, error: 'must be an https address' }).max(2_000);

export const PassageSchema = z.strictObject({
  // Unique in the file, and the same when the same source is read again.
  id: passageId,
  // `result` is what code printed; `data` is a value from a settings or manifest file.
  kind: z.enum(['text', 'list', 'code', 'table', 'result', 'data']),
  // The headings above the passage, outermost first. A heading is no passage: alone it says nothing.
  section: z.array(text(200)).max(6).default([]),
  // The source's own words, at most cleaned with cleanSourceText. A table's rows go here too, one
  // line per row with ' | ' between the cells (tableText), because quotes are looked up here.
  text: text(MAX_PASSAGE_CHARACTERS, true),
  // The same table as cells, the header row first.
  rows: z.array(z.array(z.string().max(300)).min(1).max(30)).min(2).max(200).optional(),
  // Where it stands, in the shape a brief's fact needs: a repository file with its commit and
  // lines, or a document with a locator such as "cell 7", "page 3" or "section Results".
  source: FactSourceSchema,
  // An address that opens this very spot, for people.
  url: webAddress.optional(),
  // What a reader knows the passage helps to answer. It is a hint, not a promise.
  helps_with: z.enum(['what_it_does', 'who_it_is_for', 'main_parts', 'how_it_is_used']).optional(),
});

// Something the reader could not give: a page without text, a limit that was reached, or a
// question for which nothing was found. The story step is told, so that it does not guess.
export const MaterialGapSchema = z.strictObject({
  // For people: 'page 3', 'cell 7', 'docs/'.
  place: text(300),
  // For programs, for example 'cell_not_run'.
  code: z.string().regex(/^[a-z][a-z0-9_]{0,59}$/, 'must be lower-case words joined by "_"'),
  // A plain sentence without a full stop.
  reason: text(500),
});

export const SourceMaterialSchema = z.strictObject({
  schema_version: z.literal(SOURCE_MATERIAL_VERSION, `must be ${SOURCE_MATERIAL_VERSION}`),
  // From what was read, so that the same source gets the same id.
  id: z.string().regex(/^src_[0-9a-f]{16}$/, 'must be "src_" followed by 16 hexadecimal digits'),
  kind: z.enum(['repository', 'notebook', 'pdf', 'deck', 'document', 'web_page']),
  title: text(200),
  origin: z.strictObject({
    url: webAddress.optional(),
    filename: text(300).optional(),
    commit: z.string().regex(/^[0-9a-f]{40}$/, 'must be 40 lower-case hexadecimal digits').optional(),
    read_at: z.iso.datetime().optional(),
    // Of the file that was read.
    sha256: sha256.optional(),
  }),
  // The licence's name, or null when one was looked for and not found. Absent: not looked for.
  licence: text(120).nullable().optional(),
  // The most useful first where the reader can tell, else in reading order: when a source is too
  // long, the story step leaves out from the end.
  passages: z.array(PassageSchema).min(1).max(MAX_PASSAGES),
  gaps: z.array(MaterialGapSchema).max(500).default([]),
});

export type Passage = z.output<typeof PassageSchema>;
export type MaterialGap = z.output<typeof MaterialGapSchema>;
export type SourceMaterial = z.output<typeof SourceMaterialSchema>;
export type SourceMaterialReading = { status: 'valid'; material: SourceMaterial } | { status: 'refused'; reason: string };

export function readSourceMaterial(bytes: Uint8Array): SourceMaterialReading {
  if (bytes.length > MAX_SOURCE_BYTES) {
    return refused(`it is larger than ${MAX_SOURCE_BYTES / 1_000_000} MB`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return refused('it is not valid JSON text in UTF-8');
  }
  return parseSourceMaterial(raw);
}

export function parseSourceMaterial(raw: unknown): SourceMaterialReading {
  const parsed = SourceMaterialSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const place = issue === undefined || issue.path.length === 0 ? 'its top level' : issue.path.join('.');
    // An unknown field's name comes from the file, so it is escaped.
    return refused(`at ${printableLine(place)}: ${printableLine(issue?.message ?? 'it has another shape')}`);
  }
  const material = parsed.data;
  const seen = new Set<string>();
  let characters = 0;
  for (const passage of material.passages) {
    if (seen.has(passage.id)) {
      return refused(`the passage id ${quoted(passage.id)} is used more than once`);
    }
    seen.add(passage.id);
    characters += passage.text.length;
  }
  if (characters > MAX_SOURCE_CHARACTERS) {
    return refused(`its passages hold more than ${MAX_SOURCE_CHARACTERS} characters together`);
  }
  return { status: 'valid', material };
}

function refused(problem: string): SourceMaterialReading {
  return { status: 'refused', reason: `The source material cannot be used: ${problem}.` };
}

// ── For readers ──────────────────────────────────────────────────────────────

const EVERY_UNSUPPORTED = new RegExp(UNSUPPORTED_CHARACTER.source, 'gu');

// A source's text with the characters replaced that no passage may hold. Words, line breaks and
// the order of the text stay as they are.
export function cleanSourceText(sourceText: string): string {
  const lines = sourceText.replaceAll('\r\n', '\n').replaceAll('\r', '\n').split('\n');
  const cleaned = lines.map((line) => line.replaceAll('\t', '    ').replace(EVERY_UNSUPPORTED, ' ').trimEnd());
  // By hand, because /\n+$/ takes minutes on a file of many empty lines.
  let first = 0;
  let last = cleaned.length;
  while (first < last && cleaned[first] === '') first += 1;
  while (last > first && cleaned[last - 1] === '') last -= 1;
  return cleaned.slice(first, last).join('\n');
}

// A long text as pieces that each fit in a passage, cut between paragraphs where possible, then
// between lines, then between words. A text without any of these is cut where it is full.
export function splitIntoPassageTexts(sourceText: string, maxCharacters: number = MAX_PASSAGE_CHARACTERS): string[] {
  const pieces: string[] = [];
  let rest = sourceText.trim();
  while (rest.length > maxCharacters) {
    const start = rest.slice(0, maxCharacters + 1);
    const cut = ['\n\n', '\n', ' '].map((gap) => start.lastIndexOf(gap)).find((position) => position > maxCharacters / 2);
    let end = cut ?? maxCharacters;
    // Never between the two halves of one character.
    if (cut === undefined && /[\ud800-\udbff]/.test(rest.charAt(end - 1))) {
      end -= 1;
    }
    pieces.push(rest.slice(0, end).trimEnd());
    rest = rest.slice(end).trimStart();
  }
  return rest === '' ? pieces : [...pieces, rest];
}

export function tableText(rows: readonly (readonly string[])[]): string {
  return rows.map((row) => row.map((cell) => cell.replace(/\s+/g, ' ').trim()).join(' | ')).join('\n');
}
