// One attempt at one case: the ordinary command in a fresh copy of the input, as a person would run
// it. The command gets the input alone. What is expected of it never reaches its folder.
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { clipped, printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { checkProhibitedWords, checkRequiredWords } from './claim-words.ts';
import type { ExperimentCase, ExperimentClaim } from './experiment-file.ts';
import { sha256Of } from './record-files.ts';
import type { Attempt, Mark, RunRecord } from './run-record.ts';

export interface CommandResult {
  exitCode: number | null;
  output: string;
  // The last line it printed as an error.
  lastError: string;
}

// Runs one Briefrender command. A test passes its own, so that no test reaches a model.
export type CommandRunner = (args: string[], options: { contentInTraces: boolean }) => Promise<CommandResult>;

export interface AttemptOrder {
  item: ExperimentCase;
  attempt: number;
  // The digest of the approved price of one attempt, or null for a free rehearsal.
  digest: string | null;
  experimentId: string;
  variant: RunRecord['variant'];
}

const NOTHING_SPENT = {
  tokens: { input: 0, output: 0 },
  costs: { model_estimated_usd: 0, model_paid_usd: 0, judge_estimated_usd: 0, voice_and_render_estimated_usd: 0 },
  seconds: 0,
  retries: 0,
};

export function attemptPath(caseId: string, attempt: number): string {
  return `attempts/${caseId}-${attempt}`;
}

export function notRun(item: ExperimentCase, attempt: number, message: string): Attempt {
  const failure = { step: null, code: 'not_run', message };
  return { ...emptyAttempt(item, attempt), ...NOTHING_SPENT, status: 'not_run', failure };
}

function emptyAttempt(item: ExperimentCase, attempt: number) {
  return { case_id: item.id, attempt, marks: [], artifacts: [], models_that_answered: [], judge_seed: null, trace_id: null };
}

export async function runAttempt(runFolder: string, order: AttemptOrder, runCommand: CommandRunner): Promise<Attempt> {
  const { item, attempt, digest } = order;
  const path = attemptPath(item.id, attempt);
  const folder = join(runFolder, path);
  await mkdir(join(runFolder, 'attempts'), { recursive: true });
  await cp(item.inputFolder, folder, { recursive: true, errorOnExist: true, force: false });
  await writeTraceFiles(folder, order);

  const startedAt = performance.now();
  const mode = digest === null ? ['--stand-in'] : ['--confirm-cost', digest];
  const result = await runCommand([item.command, folder, ...mode], { contentInTraces: item.content_in_traces });
  const seconds = (performance.now() - startedAt) / 1000;
  await writeFile(join(folder, 'output.txt'), result.output);

  const narration = result.exitCode === 0 ? await readNarration(folder) : null;
  const failure = {
    step: 'plan' as const,
    code: result.exitCode === 0 ? 'no_plan' : `exit_${result.exitCode ?? 'killed'}`,
    message: clipped(printableSentence(result.lastError.trim() || 'It ended without saying why.'), 900),
  };
  return {
    ...emptyAttempt(item, attempt),
    status: narration === null ? 'crashed' : 'finished',
    failure: narration === null ? failure : null,
    marks: narration === null ? [] : item.claims.map((claim) => markByWords(claim, narration)),
    artifacts: await artifactsOf(folder, path),
    trace_id: await readTraceId(folder),
    ...(await readSpending(folder, digest !== null)),
    seconds,
  };
}

// For tracing: the session groups the runs of one experiment, and the second file names the attempt.
async function writeTraceFiles(folder: string, { item, attempt, digest, experimentId, variant }: AttemptOrder): Promise<void> {
  const about = {
    experiment_id: experimentId,
    variant,
    case_id: item.id,
    case_version: item.version,
    case_sha256: item.sha256,
    attempt,
    kind: digest === null ? 'rehearsal' : 'real',
  };
  await writeFile(join(folder, 'trace-session.json'), `${JSON.stringify({ session_id: experimentId })}\n`);
  await writeFile(join(folder, 'experiment-attempt.json'), `${JSON.stringify(about)}\n`);
}

async function readTraceId(folder: string): Promise<string | null> {
  const parsed = z.object({ trace_id: z.string().regex(/^[0-9a-f]{32}$/) }).safeParse(await readJson(join(folder, 'trace-written.json')));
  return parsed.success ? parsed.data.trace_id : null;
}

// ── What the command left behind ─────────────────────────────────────────────

export async function readScenes(folder: string): Promise<string[] | null> {
  try {
    return parseVideoPlan(await readJson(join(folder, 'plan.json'))).scenes.map((scene) => scene.narration.text);
  } catch {
    return null;
  }
}

async function readNarration(folder: string): Promise<string | null> {
  return (await readScenes(folder))?.join('\n') ?? null;
}

const KEPT_FILES = ['plan.json', 'plan-cost.json', 'output.txt'];

async function artifactsOf(folder: string, path: string): Promise<Attempt['artifacts']> {
  const kept = await Promise.all(
    KEPT_FILES.map(async (file) => {
      const content = await readFile(join(folder, file)).catch(() => null);
      return content === null ? [] : [{ path: `${path}/${file}`, sha256: sha256Of(content) }];
    }),
  );
  return kept.flat();
}

const CostFileSchema = z.object({
  total_cost_usd: z.number().min(0),
  calls: z.array(
    z.object({ model: z.string(), outcome: z.string(), usage: z.object({ input_tokens: z.int(), output_tokens: z.int(), cache_read_tokens: z.int(), cache_write_tokens: z.int() }) }),
  ),
});

async function readSpending(folder: string, isPaid: boolean): Promise<Pick<Attempt, 'tokens' | 'costs' | 'retries' | 'models_that_answered'>> {
  const parsed = CostFileSchema.safeParse(await readJson(join(folder, 'plan-cost.json')));
  const calls = parsed.success ? parsed.data.calls : [];
  const sum = (read: (usage: (typeof calls)[number]['usage']) => number) => calls.reduce((total, call) => total + read(call.usage), 0);
  return {
    tokens: { input: sum((usage) => usage.input_tokens + usage.cache_read_tokens + usage.cache_write_tokens), output: sum((usage) => usage.output_tokens) },
    costs: {
      ...NOTHING_SPENT.costs,
      model_estimated_usd: parsed.success ? parsed.data.total_cost_usd : 0,
      // Our own sum from the price list. Only the provider's bill says what was paid.
      model_paid_usd: isPaid ? null : 0,
    },
    retries: calls.filter((call) => call.outcome === 'failed').length,
    // The cost file names the models that were asked for, not the ones that answered.
    models_that_answered: [],
  };
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

function markByWords(claim: ExperimentClaim, narration: string): Mark {
  const isWanted = claim.wanted === 'present';
  const { outcome, why } = isWanted ? checkRequiredWords(claim, narration) : checkProhibitedWords(claim, narration);
  // A wanted claim fails because it is missing, an unwanted one because it is there.
  const found = outcome === 'not_met' ? { plan: !isWanted } : {};
  return { id: claim.id, found, outcome, evaluator: 'claim_words', opinion: null, why };
}
