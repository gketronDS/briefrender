// A story: what one video will say, for one kind of viewer, before any slide exists. The story
// step (apps/orchestrator/story) proposes it from a source; a person changes and approves it; the
// approved story becomes a brief. It is kept as story.json in the project's folder.
//
// Every statement carries the source's own words that support it, with their place, so the story
// can be judged without opening the source.
import { z } from 'zod';
import { FactSourceSchema, text } from './brief.ts';
import type { FactSource } from './brief.ts';
import { printableLine, quoted } from './printable-text.ts';

export const STORY_FILE = 'story.json';
export const STORY_VERSION = 1;
export const MAX_STORY_BYTES = 1_000_000;
export const MAX_STORY_POINTS = 10;
export const MAX_STATEMENTS = 3;
export const MAX_QUOTES = 3;
// The limits of a brief's slides, where these texts end up.
export const MAX_TITLE_CHARACTERS = 70;
export const MAX_HEADING_CHARACTERS = 70;
export const MAX_STATEMENT_CHARACTERS = 90;
export const MAX_QUOTE_CHARACTERS = 300;

export const AUDIENCES = ['client', 'public', 'executive'] as const;

export const StoryRequestSchema = z.strictObject({
  audience: z.enum(AUDIENCES, 'must be client, public or executive'),
  // What the viewer should be able to do afterwards, in the person's words.
  outcome: text(200),
});

export const QuoteSchema = z.strictObject({
  passage_id: z.string().max(40),
  // Exactly the source's words, except that a line break or a run of spaces is one space.
  text: text(MAX_QUOTE_CHARACTERS),
  // Copied from the passage, so the story still says where its words are from when the source is
  // read again.
  source: FactSourceSchema,
  url: z.url({ protocol: /^https$/, error: 'must be an https address' }).max(2_000).optional(),
});

export const StatementSchema = z.strictObject({
  // Stays the same when other statements are removed or moved.
  id: z.string().regex(/^s[0-9]{1,2}_[0-9]$/, 'must be a statement id such as "s1_2"'),
  text: text(MAX_STATEMENT_CHARACTERS),
  quotes: z.array(QuoteSchema).min(1).max(MAX_QUOTES),
  // True once a person has put it in their own words: the quotes are then where it started, and
  // the person answers for the wording.
  own_words: z.boolean(),
});

export const StoryPointSchema = z.strictObject({
  id: z.string().regex(/^s[0-9]{1,2}$/, 'must be a point id such as "s1"'),
  heading: text(MAX_HEADING_CHARACTERS),
  heading_own_words: z.boolean(),
  statements: z.array(StatementSchema).min(1).max(MAX_STATEMENTS),
});

// Why a proposed text is not in the story. `quote_not_found`, `number_not_in_quote` and
// `cannot_be_shown` are found by comparing text; `not_supported` is a second model reading.
export const DROP_REASONS = ['quote_not_found', 'number_not_in_quote', 'cannot_be_shown', 'not_supported'] as const;

export const DroppedTextSchema = z.strictObject({
  text: text(400),
  reason: z.enum(DROP_REASONS),
  // A plain sentence for people.
  explanation: text(500),
});

export const StorySchema = z.strictObject({
  schema_version: z.literal(STORY_VERSION, `must be ${STORY_VERSION}`),
  // Goes up with every change and every new proposal, so an old page cannot change a newer story.
  revision: z.number().int().min(1),
  source: z.strictObject({
    id: z.string().max(40),
    title: text(200),
    // Of the source material the story was written from.
    material_sha256: z.string().regex(/^[0-9a-f]{64}$/),
    passages: z.number().int().min(1),
    // How many of them the writer was shown. The rest did not fit.
    passages_read: z.number().int().min(1),
  }),
  request: StoryRequestSchema,
  written_by: z.discriminatedUnion('kind', [
    // It only copies sentences, to try the steps for free.
    z.strictObject({ kind: z.literal('stand_in') }),
    z.strictObject({ kind: z.literal('model'), model: z.string().max(100) }),
  ]),
  title: text(MAX_TITLE_CHARACTERS),
  title_own_words: z.boolean(),
  points: z.array(StoryPointSchema).min(1).max(MAX_STORY_POINTS),
  // What the source also says and this viewer does not need, or what the source does not answer.
  left_out: z.array(z.strictObject({ topic: text(120), reason: text(300) })).max(10),
  // What was proposed and taken out again, because the source does not support it.
  dropped: z.array(DroppedTextSchema).max(100),
  // A new proposal would lose what a person did, so it is not made without asking.
  changed_by_person: z.boolean(),
  // Set when this revision was approved; any change clears it.
  approved: z.boolean(),
  // Of the brief.json that the last approval wrote, to tell it from one that a person edited.
  brief_sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
});

// What a person can do with a proposed story (apps/orchestrator/story/change-story.ts does it).
// A new text is checked there, so that the refusal can say what is wrong with it.
const newText = z.string().max(1_000);
const shortId = z.string().max(40);
export const StoryChangeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('remove_point'), point_id: shortId }),
  z.strictObject({ kind: z.literal('remove_statement'), statement_id: shortId }),
  // `to` is the position the point will have, counted from 0.
  z.strictObject({ kind: z.literal('move_point'), point_id: shortId, to: z.number().int().min(0) }),
  z.strictObject({ kind: z.literal('reword_title'), text: newText }),
  z.strictObject({ kind: z.literal('reword_heading'), point_id: shortId, text: newText }),
  z.strictObject({ kind: z.literal('reword_statement'), statement_id: shortId, text: newText }),
]);
export const StoryChangesSchema = z.array(StoryChangeSchema).min(1).max(100);

export type StoryChange = z.output<typeof StoryChangeSchema>;
export type Audience = (typeof AUDIENCES)[number];
export type StoryRequest = z.output<typeof StoryRequestSchema>;
export type Quote = z.output<typeof QuoteSchema>;
export type Statement = z.output<typeof StatementSchema>;
export type StoryPoint = z.output<typeof StoryPointSchema>;
export type DropReason = (typeof DROP_REASONS)[number];
export type DroppedText = z.output<typeof DroppedTextSchema>;
export type Story = z.output<typeof StorySchema>;
export type StoryReading = { status: 'valid'; story: Story } | { status: 'refused'; reason: string };

// Where a quote stands, for people: 'churn.ipynb, cell 7' or 'README.md, lines 3 to 9'.
export function placeOfSource(source: FactSource): string {
  switch (source.kind) {
    case 'document':
      return source.locator === undefined ? source.name : `${source.name}, ${source.locator}`;
    case 'file': {
      const [first, last] = source.lines ?? [];
      const lines = first === undefined ? '' : first === last ? `, line ${first}` : `, lines ${first} to ${last}`;
      return `${source.path}${lines}`;
    }
    case 'git_commit':
      return `commit ${source.sha.slice(0, 7)}`;
    case 'pull_request':
      return `pull request ${source.number}`;
    case 'test_run':
      return `test run at commit ${source.commit.slice(0, 7)}`;
    case 'statement':
      return `said by ${source.by}`;
    case 'delivery_count':
      return `the pull requests of ${source.repository}`;
  }
}

export function readStoryBytes(bytes: Uint8Array): StoryReading {
  if (bytes.length > MAX_STORY_BYTES) {
    return refused(`it is larger than ${MAX_STORY_BYTES / 1_000_000} MB`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return refused('it is not valid JSON text in UTF-8');
  }
  return parseStory(raw);
}

export function parseStory(raw: unknown): StoryReading {
  const parsed = StorySchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const place = issue === undefined || issue.path.length === 0 ? 'its top level' : issue.path.join('.');
    return refused(`at ${printableLine(place)}: ${printableLine(issue?.message ?? 'it has another shape')}`);
  }
  const ids = parsed.data.points.flatMap((point) => [point.id, ...point.statements.map((statement) => statement.id)]);
  const repeatedId = ids.find((id, index) => ids.indexOf(id) !== index);
  return repeatedId === undefined ? { status: 'valid', story: parsed.data } : refused(`the id ${quoted(repeatedId)} is used more than once`);
}

function refused(problem: string): StoryReading {
  return { status: 'refused', reason: `The story cannot be used: ${problem}.` };
}
