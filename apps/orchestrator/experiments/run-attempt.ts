// One attempt at one case: the ordinary command in a fresh copy of the input, as a person would run
// it. The command gets the input alone. What is expected of it never reaches its folder.
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { clipped, printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { RETRY_LABEL_SUFFIX } from '../director/narrate.ts';
import { checkProhibitedWords, checkRequiredWords } from './claim-words.ts';
import { caseFingerprint } from './experiment-file.ts';
import type { ExperimentCase, ExperimentClaim } from './experiment-file.ts';
import type { CasePrice } from './price-experiment.ts';
import { sha256Of } from './record-files.ts';
import type { Attempt, Mark, RunRecord, Step } from './run-record.ts';
import { COMMAND_FACTS, commandLine } from './tried-commands.ts';
import type { CommandName } from './tried-commands.ts';

export interface CommandResult {
  exitCode: number | null;
  output: string;
  // The end of what it printed as errors.
  lastError: string;
}

// Runs one Briefrender command. A test passes its own, so that no test reaches a model.
export type CommandRunner = (args: string[], options: { contentInTraces: boolean }) => Promise<CommandResult>;

export interface AttemptOrder {
  item: ExperimentCase;
  attempt: number;
  // The approved price of one attempt, or null for a free rehearsal.
  price: CasePrice | null;
  experimentId: string;
  variant: RunRecord['variant'];
  // Whether somebody asked to stop.
  isStopped: () => boolean;
}

export function attemptPath(caseId: string, attempt: number): string {
  return `attempts/${caseId}-${attempt}`;
}

// An attempt that says nothing about the version, because the exam itself went wrong or was stopped.
export function notRun(caseId: string, attempt: number, message: string, atMostUsd = 0): Attempt {
  return {
    case_id: caseId,
    attempt,
    status: 'not_run',
    failure: { step: null, code: 'not_run', message: shortened(message) },
    marks: [],
    artifacts: [],
    models_that_answered: [],
    judge_seed: null,
    trace_id: null,
    tokens: { input: 0, output: 0 },
    costs: { model_estimated_usd: 0, model_at_most_usd: atMostUsd, model_paid_usd: atMostUsd === 0 ? 0 : null, judge_estimated_usd: 0, voice_and_render_estimated_usd: 0 },
    seconds: 0,
    retries: 0,
  };
}

function shortened(message: string): string {
  return clipped(printableSentence(message.trim() || 'It ended without saying why.'), 900);
}

// Never throws: what the attempts before it found has to reach the record.
export async function runAttempt(runFolder: string, order: AttemptOrder, runCommand: CommandRunner): Promise<Attempt> {
  const { item, attempt, price, isStopped } = order;
  const path = attemptPath(item.id, attempt);
  const folder = join(runFolder, path);
  let mayHaveSpent = false;
  try {
    await mkdir(join(runFolder, 'attempts'), { recursive: true });
    await cp(item.inputFolder, folder, { recursive: true, errorOnExist: true, force: false });
    if ((await caseFingerprint(item.definition, folder)) !== item.sha256) {
      return notRun(item.id, attempt, `The input of ${item.id} changed during the run.`);
    }
    await writeTraceFiles(folder, order);
    // Copying can take a while, so this is the last moment to look.
    if (isStopped()) {
      return notRun(item.id, attempt, 'The run was stopped.');
    }
    mayHaveSpent = true;
    const startedAt = performance.now();
    const result = await runCommand(commandLine(item.command, folder, price?.digest ?? null), { contentInTraces: item.content_in_traces });
    const seconds = (performance.now() - startedAt) / 1000;
    await writeFile(join(folder, 'output.txt'), result.output);
    return await readResult({ order, folder, path, result, seconds });
  } catch (error) {
    return notRun(item.id, attempt, error instanceof Error ? error.message : 'unknown problem', mayHaveSpent ? (price?.maxUsd ?? 0) : 0);
  }
}

interface CommandEnded {
  order: AttemptOrder;
  folder: string;
  path: string;
  result: CommandResult;
  seconds: number;
}

async function readResult({ order, folder, path, result, seconds }: CommandEnded): Promise<Attempt> {
  const { item, attempt, price } = order;
  const { step, resultFile, costFile } = COMMAND_FACTS[item.command.name];
  // The result is written last. Whoever was stopped after that, while sending traces, is done.
  const wasStopped = result.exitCode === null || result.exitCode > 128;
  const narration = result.exitCode === 0 || wasStopped ? await readNarration(folder, item.command.name) : null;
  const code = result.exitCode === 0 ? 'no_result' : `exit_${result.exitCode ?? 'killed'}`;
  return {
    case_id: item.id,
    attempt,
    status: narration === null ? 'crashed' : 'finished',
    failure: narration === null ? { step, code, message: shortened(result.lastError) } : null,
    marks: narration === null ? [] : item.claims.map((claim) => markByWords(claim, narration, step)),
    artifacts: await artifactsOf(folder, path, [resultFile, costFile, 'output.txt']),
    // The cost file names the models that were asked for, not the ones that answered.
    models_that_answered: [],
    judge_seed: null,
    trace_id: await readTraceId(folder),
    ...(await readSpending(join(folder, costFile), price)),
    seconds,
  };
}

// For tracing: the session groups the runs of one experiment, and the second file names the attempt.
async function writeTraceFiles(folder: string, { item, attempt, price, experimentId, variant }: AttemptOrder): Promise<void> {
  const about = {
    experiment_id: experimentId,
    variant,
    case_id: item.id,
    case_version: item.version,
    case_sha256: item.sha256,
    attempt,
    kind: price === null ? 'rehearsal' : 'real',
  };
  await writeFile(join(folder, 'trace-session.json'), `${JSON.stringify({ session_id: experimentId })}\n`);
  await writeFile(join(folder, 'experiment-attempt.json'), `${JSON.stringify(about)}\n`);
}

async function readTraceId(folder: string): Promise<string | null> {
  const parsed = z.object({ trace_id: z.string().regex(/^[0-9a-f]{32}$/) }).safeParse(await readJson(join(folder, 'trace-written.json')));
  return parsed.success ? parsed.data.trace_id : null;
}

// ── What the command left behind ─────────────────────────────────────────────

export async function readTexts(folder: string, command: CommandName): Promise<string[] | null> {
  const { resultFile, textsOf } = COMMAND_FACTS[command];
  try {
    return textsOf(await readJson(join(folder, resultFile)));
  } catch {
    return null;
  }
}

async function readNarration(folder: string, command: CommandName): Promise<string | null> {
  return (await readTexts(folder, command))?.join('\n') ?? null;
}

async function artifactsOf(folder: string, path: string, files: string[]): Promise<Attempt['artifacts']> {
  const kept = await Promise.all(
    files.map(async (file) => {
      const content = await readFile(join(folder, file)).catch(() => null);
      return content === null ? [] : [{ path: `${path}/${file}`, sha256: sha256Of(content) }];
    }),
  );
  return kept.flat();
}

const CostFileSchema = z.object({
  total_cost_usd: z.number().min(0),
  counted_against_approval: z.object({ cost_usd: z.number().min(0) }).nullable(),
  calls: z.array(
    z.object({
      label: z.string(),
      // Answered by a reply that was saved earlier, which costs nothing.
      from_cache: z.boolean(),
      usage: z.object({ input_tokens: z.int(), output_tokens: z.int(), cache_read_tokens: z.int(), cache_write_tokens: z.int() }),
    }),
  ),
});

async function readSpending(path: string, price: CasePrice | null): Promise<Pick<Attempt, 'tokens' | 'costs' | 'retries'>> {
  const parsed = CostFileSchema.safeParse(await readJson(path));
  const file = parsed.success ? parsed.data : null;
  const calls = file?.calls.filter((call) => !call.from_cache) ?? [];
  const sum = (read: (usage: (typeof calls)[number]['usage']) => number) => calls.reduce((total, call) => total + read(call.usage), 0);
  // Without a cost file nobody knows what was sent, so the whole approved price counts.
  const atMost = price === null ? 0 : (file?.counted_against_approval?.cost_usd ?? price.maxUsd);
  return {
    tokens: { input: sum((usage) => usage.input_tokens + usage.cache_read_tokens + usage.cache_write_tokens), output: sum((usage) => usage.output_tokens) },
    costs: {
      model_estimated_usd: file?.total_cost_usd ?? 0,
      model_at_most_usd: atMost,
      // These are our own sums from the price list. Only the provider's bill says what was paid.
      model_paid_usd: price === null ? 0 : null,
      judge_estimated_usd: 0,
      voice_and_render_estimated_usd: 0,
    },
    retries: calls.filter((call) => call.label.endsWith(RETRY_LABEL_SUFFIX)).length,
  };
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

function markByWords(claim: ExperimentClaim, narration: string, step: Step): Mark {
  const isWanted = claim.wanted === 'present';
  const { outcome, why } = isWanted ? checkRequiredWords(claim, narration) : checkProhibitedWords(claim, narration);
  // A wanted claim fails because it is missing, an unwanted one because it is there.
  const found = outcome === 'not_met' ? { [step]: !isWanted } : {};
  return { id: claim.id, found, outcome, evaluator: 'claim_words', opinion: null, why };
}
