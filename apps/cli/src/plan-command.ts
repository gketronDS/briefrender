// The `plan` command: turn the deck.json that step 1 wrote into plan.json.
//
//   --preview               count the requests, estimate the cost, print the digest; send nothing
//   --stand-in              write a plan with the free stand-in (no key, no network, no cost)
//   --confirm-cost <digest> a real, paid run, allowed only with the digest the preview printed
//
// Every refusal is one plain sentence, and an error is shown as its message only: never
// its cause or a stack trace, which could carry request details.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as z from 'zod';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { planNotes } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { runDirector, tracingVariablesSet } from '../../orchestrator/director/director-graph.ts';
import type { DirectorStep } from '../../orchestrator/director/director-graph.ts';
import { FREE_STAND_IN_NOTE, createFreeStandInGateway } from '../../orchestrator/director/free-stand-in.ts';
import { PlanError } from '../../orchestrator/director/plan-errors.ts';
import { defaultPlanSettings } from '../../orchestrator/director/plan-settings.ts';
import type { PlanSettings } from '../../orchestrator/director/plan-settings.ts';
import { formatPreview, previewPlanRun } from '../../orchestrator/director/preview.ts';
import type { RunPreview } from '../../orchestrator/director/preview.ts';
import { createAnthropicGateway } from '../../orchestrator/gateway/anthropic-gateway.ts';
import { withBudgetGuard } from '../../orchestrator/gateway/budget-guard.ts';
import type { BudgetGuardCount } from '../../orchestrator/gateway/budget-guard.ts';
import { GatewayError } from '../../orchestrator/gateway/model-gateway.ts';
import { PRICE_TABLE } from '../../orchestrator/gateway/model-prices.ts';
import { withReplyCache } from '../../orchestrator/gateway/reply-cache.ts';
import {
  createUsageLedger,
  dollarsRoundedUp,
  formatCostTable,
  stageCostRows,
  withUsageLedger,
} from '../../orchestrator/gateway/usage-ledger.ts';
import type { UsageLedger } from '../../orchestrator/gateway/usage-ledger.ts';
import type { CliIo } from './cli.ts';
import { PLAN_USAGE_LINE, firstUnpricedModel, parsePlanArguments } from './plan-arguments.ts';
import type { PlanArguments } from './plan-arguments.ts';
import {
  REPLY_CACHE_FOLDER,
  appendJsonLine,
  costFileJson,
  fileSystemError,
  findUnwritablePlace,
  planCostHistoryPath,
  planCostJsonPath,
  planJsonPath,
  totalCostUsd,
  writeJsonFile,
} from './plan-files.ts';
import type { ApprovedRun } from './plan-files.ts';

// What the command may read from the outside world. main.ts passes the real environment
// and the real fetch; tests pass their own, so no test can reach a model provider.
export interface PlanEnvironment {
  env: Readonly<Record<string, string | undefined>>;
  fetch: typeof fetch;
}

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

const DIGEST_PATTERN = /^[0-9a-f]{64}$/;

// ── Checks made before anything else ─────────────────────────────────────────

// The sentence that refuses this mode in this environment, or null when it may go on.
// Tracing matters only where the LangGraph graph runs (the preview does not run it).
function environmentRefusal(args: PlanArguments, env: PlanEnvironment['env']): string | null {
  if (args.mode.kind === 'preview') {
    return null;
  }
  const tracingVariable = tracingVariablesSet(env)[0];
  if (tracingVariable !== undefined) {
    return `LangSmith tracing is turned on (${tracingVariable}), which would send the deck's text to LangSmith. Unset it and run again.`;
  }
  if (args.mode.kind === 'stand-in') {
    return null;
  }
  if (!isSet(env.ANTHROPIC_API_KEY)) {
    return 'ANTHROPIC_API_KEY is not set. Nothing was sent.';
  }
  // The SDK adds these headers to every request and has no option to leave them out.
  if (isSet(env.ANTHROPIC_CUSTOM_HEADERS)) {
    return 'ANTHROPIC_CUSTOM_HEADERS is set, which would add headers to every request. Unset it and run again. Nothing was sent.';
  }
  return null;
}

function isSet(value: string | undefined): value is string {
  return value !== undefined && value !== '';
}

// Reads <folder>/deck.json. Returns the deck, or the sentence that says why it cannot.
async function readDeckFolder(folder: string): Promise<Deck | string> {
  const deckPath = join(folder, 'deck.json');
  let deckText: string;
  try {
    deckText = await readFile(deckPath, 'utf8');
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    return `Cannot read deck: ${deckPath} (${fileError.code})`;
  }

  try {
    return parseDeck(JSON.parse(deckText));
  } catch (error) {
    return `Cannot read deck: ${deckPath} is not a deck (${whyNotADeck(error)})`;
  }
}

function whyNotADeck(error: unknown): string {
  if (error instanceof z.ZodError) {
    const firstIssue = error.issues[0];
    const issuePath = firstIssue?.path.join('.') ?? '';
    return `${issuePath === '' ? '(top level)' : issuePath}: ${firstIssue?.message ?? 'invalid'}`;
  }
  if (error instanceof SyntaxError) {
    return 'not valid JSON';
  }
  return error instanceof Error ? error.message : 'unreadable';
}

function settingsFor(deck: Deck, args: PlanArguments): PlanSettings {
  const settings = defaultPlanSettings(deck);
  settings.annotate.model = args.models.annotate ?? settings.annotate.model;
  settings.outline.model = args.models.outline ?? settings.outline.model;
  settings.narration.model = args.models.narration ?? settings.narration.model;
  return settings;
}

// An error's message only (see the top of this file).
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'an unexpected error';
}

// The preview, or the plain sentence that refuses the deck (too large, unsafe, unsupported).
async function previewOrRefusal(deck: Deck, settings: PlanSettings): Promise<RunPreview | string> {
  try {
    return await previewPlanRun(deck, settings);
  } catch (error) {
    if (error instanceof PlanError || error instanceof GatewayError) {
      return error.message;
    }
    throw error;
  }
}

// ── Printing ─────────────────────────────────────────────────────────────────

function printLines(stream: CliIo['stdout'], lines: string[]): void {
  for (const line of lines) {
    stream.write(`${line}\n`);
  }
}

function printStepDone(io: CliIo): (step: DirectorStep) => void {
  return (step) => io.stdout.write(`Done: ${step}\n`);
}

function planLine(plan: VideoPlan): string {
  return `Plan ${plan.id}: ${plan.scenes.length} scenes, ${plan.total_duration.toFixed(1)} s`;
}

// The guard adds the same costs as the ledger, but not always in the same order when
// requests run at the same time, so the two sums can differ in their last binary digits.
// A difference this small is that noise, not a request of unknown cost: the smallest
// ceiling is far larger.
const SUM_ORDER_NOISE_USD = 1e-9;

// The line shown only when the guard counted more than the known costs: a request failed
// without a usage report, or was still in flight. A normal run prints no such line.
function countedLines(spentUsd: number, counted: BudgetGuardCount): string[] {
  const countedMoreThanSpent = counted.countedCostUsd - spentUsd > SUM_ORDER_NOISE_USD;
  if (!countedMoreThanSpent) {
    return [];
  }
  return [`Counted against the approved limit: ${dollarsRoundedUp(counted.countedCostUsd)} (includes requests whose cost is not known)`];
}

function costLines(ledger: UsageLedger, approved: ApprovedRun, counted: BudgetGuardCount): string[] {
  const spentUsd = totalCostUsd(ledger.records);
  return [
    ...formatCostTable(stageCostRows(ledger.records), PRICE_TABLE),
    `Total: $${spentUsd.toFixed(4)} (approved at most $${approved.maxCostUsd.toFixed(4)})`,
    ...countedLines(spentUsd, counted),
  ];
}

// Writes a file (or, with 'append', adds one line to it) and reports a failure as one
// plain line. Returns false if it failed.
async function writeOutputFile(io: CliIo, path: string, value: unknown, how: 'replace' | 'append' = 'replace'): Promise<boolean> {
  try {
    if (how === 'append') {
      await appendJsonLine(path, value);
    } else {
      await writeJsonFile(path, value);
    }
    return true;
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    io.stderr.write(`Cannot write output: ${fileError.path ?? path} (${fileError.code})\n`);
    return false;
  }
}

// ── The three modes ──────────────────────────────────────────────────────────

async function runPreviewMode(args: PlanArguments, deck: Deck, settings: PlanSettings, io: CliIo): Promise<number> {
  const preview = await previewOrRefusal(deck, settings);
  if (typeof preview === 'string') {
    io.stderr.write(`${preview}\n`);
    return EXIT_FAILED;
  }
  printLines(io.stdout, formatPreview(preview, args.folder));
  return EXIT_OK;
}

async function runStandInMode(args: PlanArguments, deck: Deck, settings: PlanSettings, io: CliIo): Promise<number> {
  const ledger = createUsageLedger();
  const gateway = withUsageLedger(createFreeStandInGateway(), ledger);

  let plan: VideoPlan;
  try {
    plan = await runDirector(deck, gateway, settings, printStepDone(io));
  } catch (error) {
    io.stderr.write(`Plan failed: ${messageOf(error)}\n`);
    return EXIT_FAILED;
  }

  // The note travels with the plan, so nobody mistakes it for a model's work later.
  const labelledPlan: VideoPlan = { ...plan, notes: [...planNotes(plan), FREE_STAND_IN_NOTE] };
  const wrotePlan = await writeOutputFile(io, planJsonPath(args.folder), labelledPlan);
  if (!wrotePlan) {
    return EXIT_FAILED;
  }
  const costFile = costFileJson(gateway.name, null, null, ledger.records);
  const wroteCost = await writeOutputFile(io, planCostJsonPath(args.folder), costFile);
  if (!wroteCost) {
    return EXIT_FAILED;
  }

  const costUsd = totalCostUsd(ledger.records);
  printLines(io.stdout, [
    planLine(labelledPlan),
    `Wrote ${planJsonPath(args.folder)}`,
    `This plan was written by the free stand-in, not by a model. Cost: $${costUsd.toFixed(4)}`,
  ]);
  return EXIT_OK;
}

async function runConfirmedMode(
  args: PlanArguments,
  confirmedDigest: string,
  deck: Deck,
  settings: PlanSettings,
  io: CliIo,
  environment: PlanEnvironment,
): Promise<number> {
  // environmentRefusal has already checked that the key is set.
  const apiKey = environment.env.ANTHROPIC_API_KEY ?? '';

  // The preview is computed again with the same function, so the digest proves the owner
  // saw this deck, these settings, these prompts and this ceiling.
  const preview = await previewOrRefusal(deck, settings);
  if (typeof preview === 'string') {
    io.stderr.write(`${preview}\n`);
    return EXIT_FAILED;
  }
  const digestMatches = DIGEST_PATTERN.test(confirmedDigest) && confirmedDigest === preview.digest;
  if (!digestMatches) {
    // The expected digest is not printed: it must come from a preview the owner read.
    io.stderr.write(
      'The cost confirmation does not match what this run would send. Nothing was sent. Run with --preview and confirm the digest it prints.\n',
    );
    return EXIT_FAILED;
  }

  const unwritable = await findUnwritablePlace(args.folder);
  if (unwritable !== null) {
    io.stderr.write(`Cannot write to ${unwritable.path} (${unwritable.code}). Nothing was sent.\n`);
    return EXIT_FAILED;
  }

  // From the inside out: the Anthropic client; the budget guard, which refuses any request
  // past the approved count or cost; the reply cache, outside the guard so a cached reply
  // uses none of the budget; the ledger, which records every call including cached ones.
  const approved: ApprovedRun = { digest: preview.digest, maxRequests: preview.maxRequests, maxCostUsd: preview.maxCostUsd };
  const ledger = createUsageLedger();
  const anthropic = createAnthropicGateway({ apiKey, fetch: environment.fetch });
  const guarded = withBudgetGuard(anthropic, { maxRequests: approved.maxRequests, maxCostUsd: approved.maxCostUsd });
  const cached = withReplyCache(guarded, join(args.folder, REPLY_CACHE_FOLDER));
  const gateway = withUsageLedger(cached, ledger);

  let plan: VideoPlan | null = null;
  let failure: string | null = null;
  try {
    plan = await runDirector(deck, gateway, settings, printStepDone(io));
  } catch (error) {
    // Any error, not only PlanError and GatewayError: money may have been spent, so the
    // cost file is still written below, and only the message is shown.
    failure = messageOf(error);
  }

  // Money spent is always recorded, whether the run succeeded or not: plan-cost.json for
  // this run, and one more line in the history, which keeps every earlier run too.
  const counted = guarded.readCount();
  const costFile = costFileJson(gateway.name, approved, counted, ledger.records);
  const runOutcome = failure === null && plan !== null ? 'ok' : 'failed';
  const wroteCostFile = await writeOutputFile(io, planCostJsonPath(args.folder), costFile);
  const wroteHistory = await writeOutputFile(io, planCostHistoryPath(args.folder), { ...costFile, outcome: runOutcome }, 'append');
  const wroteCost = wroteCostFile && wroteHistory;
  if (failure !== null || plan === null) {
    io.stderr.write(`Plan failed: ${failure ?? 'no plan was made'}\n`);
    printLines(io.stdout, costLines(ledger, approved, counted));
    return EXIT_FAILED;
  }

  const wrotePlan = await writeOutputFile(io, planJsonPath(args.folder), plan);
  printLines(io.stdout, [planLine(plan), ...(wrotePlan ? [`Wrote ${planJsonPath(args.folder)}`] : []), ...costLines(ledger, approved, counted)]);
  return wroteCost && wrotePlan ? EXIT_OK : EXIT_FAILED;
}

// ── The command ──────────────────────────────────────────────────────────────

export async function runPlanCommand(argv: string[], io: CliIo, environment: PlanEnvironment): Promise<number> {
  const args = parsePlanArguments(argv);
  if (args === null) {
    io.stderr.write(`Usage: ${PLAN_USAGE_LINE}\n`);
    return EXIT_USAGE;
  }

  const unpricedModel = firstUnpricedModel(args.models);
  if (unpricedModel !== null) {
    io.stderr.write(
      `No price is known for model ${unpricedModel}. Add it to apps/orchestrator/gateway/model-prices.ts with its source before using it.\n`,
    );
    return EXIT_USAGE;
  }

  const refusal = environmentRefusal(args, environment.env);
  if (refusal !== null) {
    io.stderr.write(`${refusal}\n`);
    return EXIT_FAILED;
  }

  const deck = await readDeckFolder(args.folder);
  if (typeof deck === 'string') {
    io.stderr.write(`${deck}\n`);
    return EXIT_FAILED;
  }
  // The job id is the deck id, so the plan id is plan_<deck id>.
  const settings = settingsFor(deck, args);

  if (args.mode.kind === 'preview') {
    return runPreviewMode(args, deck, settings, io);
  }
  if (args.mode.kind === 'stand-in') {
    return runStandInMode(args, deck, settings, io);
  }
  return runConfirmedMode(args, args.mode.digest, deck, settings, io, environment);
}
