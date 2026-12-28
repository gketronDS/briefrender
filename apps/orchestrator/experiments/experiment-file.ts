// The file that describes an experiment, experiment.json: the question, the cases, and what each
// case expects. The inputs are folders beside it. Best kept outside the repository, because a
// source can be private.
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { sha256Of } from './record-files.ts';
import { DIMENSIONS, QuestionSchema } from './run-record.ts';
import type { Ask } from './run-record.ts';
import { TriedCommandSchema } from './tried-commands.ts';

export const EXPERIMENT_FILE = 'experiment.json';

const name = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/);
const text = z.string().min(1).max(2000);

const ClaimSchema = z.strictObject({
  id: name,
  statement: text,
  wanted: z.enum(['present', 'absent']),
  dimension: z.enum(DIMENSIONS),
  capability: name,
  critical: z.boolean(),
  // For a wanted claim: each inner list holds ways to write one thing that has to be said.
  exact: z.array(z.array(text).min(1)).default([]),
  // For an unwanted claim: words that are never right, in any sentence.
  never_say: z.array(text).default([]),
});

const CaseSchema = z.strictObject({
  id: name,
  version: z.int().min(1),
  // Cases from one source share a family, and count as one in a comparison.
  family: name,
  split: name,
  approved: z.boolean(),
  // Whether traces may hold the full prompts and replies. Only for made-up or public sources.
  content_in_traces: z.boolean(),
  // The command that is tried. It runs in a fresh copy of `input` each time.
  command: TriedCommandSchema,
  input: name,
  claims: z.array(ClaimSchema).min(1).max(100),
});

const ExperimentSchema = z.strictObject({
  schema_version: z.literal(1),
  // Made once per experiment. The runs that are to be compared share it.
  experiment_id: z.uuidv4(),
  question: QuestionSchema,
  repeats: z.int().min(1).max(20),
  cases: z.array(CaseSchema).min(1).max(100),
});

export type ExperimentClaim = z.infer<typeof ClaimSchema>;
type CaseDefinition = z.infer<typeof CaseSchema>;
export type ExperimentCase = CaseDefinition & {
  // As it stands in the file.
  definition: CaseDefinition;
  sha256: string;
  inputFolder: string;
};
export type Experiment = Omit<z.infer<typeof ExperimentSchema>, 'cases'> & { cases: ExperimentCase[] };

export class ExperimentError extends Error {}

// The file alone, without its inputs: a run keeps a copy of it.
export async function readExperimentFile(folder: string): Promise<z.infer<typeof ExperimentSchema>> {
  const parsed = ExperimentSchema.safeParse(await readJson(join(folder, EXPERIMENT_FILE)));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ExperimentError(printableSentence(`${EXPERIMENT_FILE} is not valid at "${issue?.path.join('.')}": ${issue?.message}`));
  }
  // Each case gets folders of its own, and most Macs take "A" and "a" for one folder.
  const ids = parsed.data.cases.map((item) => item.id.toLowerCase());
  if (new Set(ids).size < ids.length) {
    throw new ExperimentError('Two cases have the same id.');
  }
  return parsed.data;
}

export async function readExperiment(folder: string): Promise<Experiment> {
  const file = await readExperimentFile(folder);
  const cases = await Promise.all(
    file.cases.map(async (item) => {
      const inputFolder = join(folder, item.input);
      return { ...item, inputFolder, definition: item, sha256: await caseFingerprint(item, inputFolder) };
    }),
  );
  return { ...file, cases };
}

export function asksOf(item: ExperimentCase): Ask[] {
  return item.claims.map(({ id, wanted, dimension, capability, critical }) => ({ id, wanted, dimension, capability, critical }));
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    throw new ExperimentError(printableSentence(`${path} is missing or is not JSON.`));
  }
}

// What a command reads. Anything else is refused: a saved reply or an earlier plan in the input
// would make each repeat a copy of the first.
const INPUT_NAMES = ['deck.json', 'source.json', 'assets'];

// Covers what the case expects and every byte of its input. A copy of the input has the same one.
export async function caseFingerprint(item: CaseDefinition, inputFolder: string): Promise<string> {
  // A copy of a link would lead every attempt to the one original folder.
  const isRealFolder = await lstat(inputFolder).then((found) => found.isDirectory(), () => false);
  if (!isRealFolder) {
    throw new ExperimentError(printableSentence(`${inputFolder} is not a folder, or it is a link to one.`));
  }
  const entries = await readdir(inputFolder, { withFileTypes: true, recursive: true }).catch(() => {
    throw new ExperimentError(printableSentence(`The input folder ${inputFolder} cannot be read.`));
  });
  const topNames = entries.filter((entry) => entry.parentPath === inputFolder).map((entry) => entry.name);
  const unexpected = topNames.find((topName) => !INPUT_NAMES.includes(topName)) ?? entries.find((entry) => !entry.isFile() && !entry.isDirectory())?.name;
  if (unexpected !== undefined) {
    throw new ExperimentError(printableSentence(`${inputFolder} may hold only ${INPUT_NAMES.join(', ')} and no links, but it holds ${unexpected}.`));
  }
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).toSorted();
  const contents = await Promise.all(files.map(async (path) => [path.slice(inputFolder.length), sha256Of(await readFile(path))]));
  return sha256Of(JSON.stringify([item, contents]));
}
