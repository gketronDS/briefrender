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
import type { SpanExporter } from '@opentelemetry/sdk-trace-node';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import { readDeckFacts } from '../../../packages/contracts/src/drawn-deck.ts';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { planNotes } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { outsideLinkRefusal } from '../../media-executor/src/job-files.ts';
import { runDirector, tracingVariablesSet } from '../../orchestrator/director/director-graph.ts';
import type { DirectorStep } from '../../orchestrator/director/director-graph.ts';
import { FREE_STAND_IN_NOTE, createFreeStandInGateway } from '../../orchestrator/director/free-stand-in.ts';
import { PlanError } from '../../orchestrator/director/plan-errors.ts';
import { defaultPlanSettings } from '../../orchestrator/director/plan-settings.ts';
import type { PlanSettings } from '../../orchestrator/director/plan-settings.ts';
import { formatPreview, previewPlanRun } from '../../orchestrator/director/preview.ts';
import type { RunPreview } from '../../orchestrator/director/preview.ts';
import { withSomethingToSay } from '../../orchestrator/director/stand-in-words.ts';
import { createAnthropicGateway } from '../../orchestrator/gateway/anthropic-gateway.ts';
import { withBudgetGuard } from '../../orchestrator/gateway/budget-guard.ts';
import type { BudgetGuardCount, BudgetGuardedGateway } from '../../orchestrator/gateway/budget-guard.ts';
import type { ExperimentAttempt, RunFacts, RunTracing } from '../../orchestrator/gateway/langfuse-run.ts';
import { NOT_RECORDED_LINE, findStoreRefusal, readTracingSettings, startTracing } from '../../orchestrator/gateway/langfuse-setup.ts';
import type { TracingDecision } from '../../orchestrator/gateway/langfuse-setup.ts';
import { GatewayError } from '../../orchestrator/gateway/model-gateway.ts';
import type { ModelGateway } from '../../orchestrator/gateway/model-gateway.ts';
import { PRICE_TABLE } from '../../orchestrator/gateway/model-prices.ts';
import { withReplyCache } from '../../orchestrator/gateway/reply-cache.ts';
import {
  createUsageLedger,
  dollarsRoundedUp,
  formatCostTable,
  stageCostRows,
  withUsageLedger,
} from '../../orchestrator/gateway/usage-ledger.ts';
import type { ModelCallRecord } from '../../orchestrator/gateway/usage-ledger.ts';
import type { CliIo } from './cli.ts';
import { forgetDraft, rememberDraft } from './draft-record.ts';
import { RECORDING_NOT_STARTED, forgetWrittenTrace, readAttemptForRun, rememberWrittenTrace, runFactsOf } from './experiment-files.ts';
import { firstProblem } from './input-problem.ts';
import { PLAN_USAGE_LINE, firstUnpricedModel, parsePlanArguments } from './plan-arguments.ts';
import type { PlanArguments } from './plan-arguments.ts';
import {
  PLAN_FINGERPRINT_FILE,
  REPLY_CACHE_FOLDER,
  appendJsonLine,
  costFileJson,
  fileSystemError,
  findPlanOutputLink,
  findUnwritablePlace,
  planCostHistoryPath,
  planCostJsonPath,
  planJsonPath,
  totalCostUsd,
  writeJsonFile,
} from './plan-files.ts';
import type { ApprovedRun } from './plan-files.ts';
import { withPlanLock } from './plan-lock.ts';
import { readTrackingChoice } from './tracking-choice.ts';
import { whyNotReplacePlan, writtenPlansJson } from './written-plan.ts';

// The signals that interrupt a paid run.
export type InterruptSignal = 'SIGINT' | 'SIGTERM' | 'SIGHUP';

// What the command may read from the outside world. main.ts passes the real environment
// and the real fetch; tests pass their own, so no test can reach a model provider.
//
// The command checks the key, tracing and custom headers in `env`, but the Anthropic SDK
// and LangChain read `process.env` themselves. In real use `env` must therefore be the
// process's own environment (main.ts passes it), or those checks would not cover what
// the libraries see.
export interface PlanEnvironment {
  env: Readonly<Record<string, string | undefined>>;
  fetch: typeof fetch;
  // Registers a listener for Ctrl-C (SIGINT), SIGTERM and a closed terminal (SIGHUP) and
  // returns the function that removes it. Used only while a paid run is in progress.
  // main.ts passes one built on `process`; tests pass a fake and fire it themselves.
  // Without it a paid run cannot be interrupted cleanly, as before.
  onInterrupt?: (listener: (signal: InterruptSignal) => void) => () => void;
  // Called once a paid plan is complete, right before it takes the place of plan.json and with
  // the folder still locked. The web app keeps the earlier plan here. If it fails to write, the
  // earlier plan.json stays.
  beforeReplacingPlan?: () => Promise<void>;
  // Where a traced run's spans go instead of the Langfuse server named in `env`. Only
  // tests set it, to keep them in memory. The caller sends the spans with flushTracing().
  traceExporter?: SpanExporter;
}

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

// Shells report a process ended by a signal as 128 plus the signal's number, and an
// interrupted run exits the same way: 130 for Ctrl-C.
const SIGNAL_NUMBERS: Record<InterruptSignal, number> = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 };

export function interruptedExitCode(signal: InterruptSignal): number {
  return 128 + SIGNAL_NUMBERS[signal];
}

const DIGEST_PATTERN = /^[0-9a-f]{64}$/;

// ── Checks made before anything else ─────────────────────────────────────────

// The sentence that refuses this mode in this environment, or null when it may go on.
// Tracing matters only where the LangGraph graph runs (the preview does not run it).
function environmentRefusal(args: PlanArguments, env: PlanEnvironment['env'], tracing: TracingDecision): string | null {
  if (args.mode.kind === 'preview') {
    return null;
  }
  const tracingVariable = tracingVariablesSet(env)[0];
  if (tracingVariable !== undefined) {
    return `LangSmith tracing is turned on (${tracingVariable}), which would send the deck's text to LangSmith. Unset it and run again.`;
  }
  if (tracing.kind === 'refused') {
    return tracing.refusal.message;
  }
  return args.mode.kind === 'stand-in' ? null : paidRunRefusal(env);
}

// Why no paid request can be sent from this environment, or null when it can. The story step
// (story-folder.ts) asks the same question.
export function paidRunRefusal(env: PlanEnvironment['env']): string | null {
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
    return `Cannot read deck: ${deckPath} is not a deck (${firstProblem(error)})`;
  }
}

function settingsFor(deck: Deck, args: PlanArguments): PlanSettings {
  const settings = defaultPlanSettings(deck);
  settings.annotate.model = args.models.annotate ?? settings.annotate.model;
  settings.outline.model = args.models.outline ?? settings.outline.model;
  settings.narration.model = args.models.narration ?? settings.narration.model;
  return settings;
}

// An error's message only (see the top of this file). It can come from a library.
function messageOf(error: unknown): string {
  return error instanceof Error ? printableSentence(error.message) : 'an unexpected error';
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

function costLines(records: ModelCallRecord[], approved: ApprovedRun, counted: BudgetGuardCount): string[] {
  const spentUsd = totalCostUsd(records);
  return [
    ...formatCostTable(stageCostRows(records), PRICE_TABLE),
    `Total: $${spentUsd.toFixed(4)} (approved at most $${approved.maxCostUsd.toFixed(4)})`,
    ...countedLines(spentUsd, counted),
  ];
}

// Writes a file (or, with 'append', adds one line to it) and reports a failure as one
// plain line. Returns false if it failed.
async function writeOutputFile(io: CliIo, path: string, value: unknown, how: 'replace' | 'append' = 'replace'): Promise<boolean> {
  return reportingWriteErrors(io, path, () => (how === 'append' ? appendJsonLine(path, value) : writeJsonFile(path, value)));
}

async function reportingWriteErrors(io: CliIo, path: string, write: () => Promise<void>): Promise<boolean> {
  try {
    await write();
    return true;
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    io.stderr.write(`Cannot write output: ${fileError.path ?? path} (${fileError.code})\n`);
    return false;
  }
}

// A citation that leads nowhere makes its element an ordinary one; it is said, not hidden.
const MAX_PRINTED_FACT_PROBLEMS = 5;

function printFactProblems(deck: Deck, io: CliIo): void {
  const { problems } = readDeckFacts(deck);
  for (const problem of problems.slice(0, MAX_PRINTED_FACT_PROBLEMS)) {
    io.stderr.write(`Ignored a citation: ${problem}\n`);
  }
  if (problems.length > MAX_PRINTED_FACT_PROBLEMS) {
    io.stderr.write(`Ignored ${problems.length - MAX_PRINTED_FACT_PROBLEMS} more citations.\n`);
  }
}

// ── Tracing ──────────────────────────────────────────────────────────────────

interface RunTracingPlan {
  decision: TracingDecision;
  // Null for an ordinary run.
  experimentAttempt: ExperimentAttempt | null;
}

// Starts tracing this run and says so. Returns null when tracking is turned off (nothing is
// printed) or not set up (one line says that nothing is recorded). Returns 'not-started' when the run
// should be recorded and cannot be; the sentence is printed, and the run must stop.
async function startRunTracing(
  io: CliIo,
  { decision, experimentAttempt }: RunTracingPlan,
  folder: string,
  runKind: RunFacts['environment'],
  exporter?: SpanExporter,
): Promise<RunTracing | null | 'not-started'> {
  if (decision.kind === 'not-set-up') {
    io.stdout.write(`${NOT_RECORDED_LINE}\n`);
  }
  if (decision.kind !== 'on' && decision.kind !== 'save') {
    return null;
  }
  // A function, because it may write a file into the folder: startTracing calls it only when the
  // tracing libraries could be loaded.
  const readRunFacts = () => runFactsOf(folder, runKind, experimentAttempt);
  try {
    const tracing = await startTracing(decision, exporter, readRunFacts);
    if (tracing !== null) {
      io.stdout.write(`${tracing.startLine}\n`);
    }
    return tracing;
  } catch {
    io.stderr.write(`${RECORDING_NOT_STARTED}\n`);
    return 'not-started';
  }
}

async function nameWrittenTrace(io: CliIo, folder: string, tracing: RunTracing | null): Promise<void> {
  const problem = await rememberWrittenTrace(folder, tracing);
  if (problem !== null) {
    io.stderr.write(`${problem}\n`);
  }
}

// Outermost, so replies from the cache are traced too (see gateway/tracing.ts).
function tracedGateway(gateway: ModelGateway, tracing: RunTracing | null): ModelGateway {
  return tracing === null ? gateway : tracing.traceGateway(gateway);
}

// Writes plan.json, and first what is needed to notice later that a person changed it. Looks once
// more, because the lock keeps our own commands out during the run, but not a text editor. After a
// traced run it also keeps what `check` and `render` need to add to this run's trace; the plan lock
// is held, so both files belong to the same run.
async function writePlan(io: CliIo, { folder, replace }: PlanArguments, plan: VideoPlan, tracing: RunTracing | null, beforeReplacing?: () => Promise<void>): Promise<boolean> {
  const reason = replace ? null : await whyNotReplacePlan(folder);
  if (reason !== null) {
    io.stderr.write(`${printableSentence(reason)} That happened during this run, so the new plan was not written. ${AFTER_A_LATE_CHANGE}\n`);
    return false;
  }
  if (beforeReplacing !== undefined && !(await reportingWriteErrors(io, folder, beforeReplacing))) {
    return false;
  }
  // If this fails it says so, and the plan is still worth writing.
  await writeOutputFile(io, join(folder, PLAN_FINGERPRINT_FILE), await writtenPlansJson(folder, plan));
  await forgetDraft(folder);
  const wrotePlan = await writeOutputFile(io, planJsonPath(folder), plan);
  const planTrace = tracing?.planTrace() ?? null;
  if (wrotePlan && planTrace !== null) {
    await rememberDraft(folder, plan, planTrace);
  }
  return wrotePlan;
}

const AFTER_A_LATE_CHANGE = 'To replace it, run again with --replace; replies that a model already gave are saved and cost nothing again.';

const HOW_TO_REPLACE = 'Planning again would replace it. To take a changed brief into it, use the update command. For a new plan, choose another folder, or add --replace.';

// ── The three modes ──────────────────────────────────────────────────────────

async function runPreviewMode(args: PlanArguments, deck: Deck, settings: PlanSettings, io: CliIo): Promise<number> {
  const preview = await previewOrRefusal(deck, settings);
  if (typeof preview === 'string') {
    io.stderr.write(`${preview}\n`);
    return EXIT_FAILED;
  }
  printLines(io.stdout, formatPreview(preview, args.folder, PRICE_TABLE, { replace: args.replace }));
  // Said now, before anybody approves a cost for a run that would be refused.
  const reason = args.replace ? null : await whyNotReplacePlan(args.folder);
  if (reason !== null) {
    io.stderr.write(`${printableSentence(reason)} ${HOW_TO_REPLACE}\n`);
  }
  return EXIT_OK;
}

async function runStandInMode(
  args: PlanArguments,
  deck: Deck,
  settings: PlanSettings,
  io: CliIo,
  environment: PlanEnvironment,
  tracingPlan: RunTracingPlan,
): Promise<number> {
  const ledger = createUsageLedger();
  const tracing = await startRunTracing(io, tracingPlan, args.folder, 'stand-in', environment.traceExporter);
  if (tracing === 'not-started') {
    return EXIT_FAILED;
  }
  const gateway = tracedGateway(withUsageLedger(createFreeStandInGateway(), ledger), tracing);

  let plan: VideoPlan;
  try {
    const standInSettings = await withSomethingToSay(deck, settings);
    plan = await runDirector(deck, gateway, standInSettings, printStepDone(io), tracing);
  } catch (error) {
    io.stderr.write(`Plan failed: ${messageOf(error)}\n`);
    return EXIT_FAILED;
  } finally {
    await nameWrittenTrace(io, args.folder, tracing);
  }

  // The note travels with the plan, so nobody mistakes it for a model's work later.
  const labelledPlan: VideoPlan = { ...plan, notes: [...planNotes(plan), FREE_STAND_IN_NOTE] };
  const wrotePlan = await writePlan(io, args, labelledPlan, tracing);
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
  tracingPlan: RunTracingPlan,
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
  // uses none of the budget; the ledger, which records every call including cached ones;
  // tracing, when it is on.
  const approved: ApprovedRun = { digest: preview.digest, maxRequests: preview.maxRequests, maxCostUsd: preview.maxCostUsd };
  const ledger = createUsageLedger();
  const tracing = await startRunTracing(io, tracingPlan, args.folder, 'paid', environment.traceExporter);
  if (tracing === 'not-started') {
    return EXIT_FAILED;
  }
  const anthropic = createAnthropicGateway({ apiKey, fetch: environment.fetch });
  const guarded = withBudgetGuard(anthropic, { maxRequests: approved.maxRequests, maxCostUsd: approved.maxCostUsd });
  const cached = withReplyCache(guarded, join(args.folder, REPLY_CACHE_FOLDER));
  const gateway = tracedGateway(withUsageLedger(cached, ledger), tracing);

  // The listener stays registered until both cost files and the trace's id are written, so a second signal
  // arriving with the first (a closed terminal often sends SIGHUP and SIGTERM together)
  // cannot end the process halfway through the record. It is removed right after the
  // writes, which take milliseconds, so a person's second Ctrl-C still ends the process
  // the usual way; the `finally` makes sure it is removed whatever happens.
  const interruptions = listenForInterruptions(guarded, environment.onInterrupt);
  try {
    const outcome = await Promise.race([
      directorOutcome(runDirector(deck, gateway, settings, printStepDone(io), tracing)),
      interruptions.interrupted,
    ]);

    // Money spent is always recorded, whether the run succeeded, failed or was interrupted:
    // plan-cost.json for this run, and one more line in the history, which keeps every
    // earlier run too. After an interruption a reply still in flight can settle later, so
    // the calls and the guard's count are read once, here, and both files use that reading.
    const settledRecords = [...ledger.records];
    const counted = guarded.readCount();
    const costFile = costFileJson(gateway.name, approved, counted, settledRecords);
    const wroteCostFile = await writeOutputFile(io, planCostJsonPath(args.folder), costFile);
    const wroteHistory = await writeOutputFile(io, planCostHistoryPath(args.folder), { ...costFile, outcome: outcome.kind }, 'append');
    const wroteCost = wroteCostFile && wroteHistory;
    await nameWrittenTrace(io, args.folder, tracing);
    interruptions.stopListening();

    if (outcome.kind === 'interrupted') {
      const whereRecorded = wroteCost
        ? `What was sent so far is recorded in ${planCostJsonPath(args.folder)}.`
        : 'The cost record could not be written.';
      io.stderr.write(`Interrupted by ${outcome.signal}. ${whereRecorded}\n`);
      printLines(io.stdout, costLines(settledRecords, approved, counted));
      return interruptedExitCode(outcome.signal);
    }
    if (outcome.kind === 'failed') {
      io.stderr.write(`Plan failed: ${outcome.message}\n`);
      printLines(io.stdout, costLines(settledRecords, approved, counted));
      return EXIT_FAILED;
    }

    const plan = outcome.plan;
    const wrotePlan = await writePlan(io, args, plan, tracing, environment.beforeReplacingPlan);
    printLines(io.stdout, [planLine(plan), ...(wrotePlan ? [`Wrote ${planJsonPath(args.folder)}`] : []), ...costLines(settledRecords, approved, counted)]);
    return wroteCost && wrotePlan ? EXIT_OK : EXIT_FAILED;
  } finally {
    interruptions.stopListening();
  }
}

// How a paid run ended. The kind is also the `outcome` written in the history line.
type PaidRunOutcome =
  | { kind: 'ok'; plan: VideoPlan }
  | { kind: 'failed'; message: string }
  | { kind: 'interrupted'; signal: InterruptSignal };

// The director's result as an outcome. Any error, not only PlanError and GatewayError:
// money may have been spent, so the cost files are still written, and only the message
// is shown. After an interruption nobody waits for this, so it must never reject.
function directorOutcome(directorRun: Promise<VideoPlan>): Promise<PaidRunOutcome> {
  return directorRun.then(
    (plan): PaidRunOutcome => ({ kind: 'ok', plan }),
    (error: unknown): PaidRunOutcome => ({ kind: 'failed', message: messageOf(error) }),
  );
}

interface InterruptionListener {
  // Settles at the first interruption; never settles without a hook.
  interrupted: Promise<PaidRunOutcome>;
  // Removes the listener. Safe to call more than once: only the first call removes it.
  stopListening: () => void;
}

// Listens for interruptions of a paid run. On the first one the guard is stopped inside
// the listener itself, before any other code can run, so no request can start after it.
// The director is then no longer waited for: a reply already in flight may still arrive
// and be cached, but every later send is refused. A later signal, while the listener is
// still registered, changes nothing.
function listenForInterruptions(guard: BudgetGuardedGateway, onInterrupt: PlanEnvironment['onInterrupt']): InterruptionListener {
  let removeListener: (() => void) | null = null;
  const interrupted = new Promise<PaidRunOutcome>((resolve) => {
    if (onInterrupt === undefined) return;
    removeListener = onInterrupt((signal) => {
      guard.stop(`The run was interrupted (${signal}), so nothing more was sent.`);
      resolve({ kind: 'interrupted', signal });
    });
  });

  function stopListening(): void {
    const remove = removeListener;
    removeListener = null;
    remove?.();
  }
  return { interrupted, stopListening };
}

// ── The command ──────────────────────────────────────────────────────────────

export async function runPlanCommand(argv: string[], io: CliIo, environment: PlanEnvironment): Promise<number> {
  // An earlier version had this flag. Whoever still passes it wants no tracking, so they are told
  // where that is chosen now, not only that the arguments are wrong.
  if (argv.includes('--no-tracking')) {
    io.stderr.write('--no-tracking is no longer used: turn tracking off for good with: npm run cli -- tracking off\n');
    return EXIT_USAGE;
  }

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

  // Decided once, so the whole run follows the same choice.
  const tracingDecision = readTracingSettings(environment.env, await readTrackingChoice(environment.env));
  const refusal = environmentRefusal(args, environment.env, tracingDecision);
  if (refusal !== null) {
    io.stderr.write(`${refusal}\n`);
    return EXIT_FAILED;
  }
  const storeRefusal = args.mode.kind === 'preview' ? null : await findStoreRefusal(tracingDecision);
  if (storeRefusal !== null) {
    io.stderr.write(`${printableSentence(storeRefusal.message)}\n`);
    return EXIT_FAILED;
  }

  const deck = await readDeckFolder(args.folder);
  if (typeof deck === 'string') {
    io.stderr.write(`${deck}\n`);
    return EXIT_FAILED;
  }
  // The job id is the deck id, so the plan id is plan_<deck id>.
  const settings = settingsFor(deck, args);
  printFactProblems(deck, io);

  if (args.mode.kind === 'preview') {
    return runPreviewMode(args, deck, settings, io);
  }

  // Both other modes write into the folder. Each refusal here comes before the first request.
  const { mode } = args;
  const outsideLink = await findPlanOutputLink(args.folder, mode.kind);
  if (outsideLink !== null) {
    io.stderr.write(`${outsideLinkRefusal(outsideLink, 'sent or written')}\n`);
    return EXIT_FAILED;
  }
  const attemptReading = await readAttemptForRun(args.folder, mode.kind === 'confirm-cost');
  if (attemptReading.kind === 'problem') {
    io.stderr.write(`${attemptReading.message}\n`);
    return EXIT_FAILED;
  }
  const experimentAttempt = attemptReading.kind === 'attempt' ? attemptReading.attempt : null;
  const tracingPlan: RunTracingPlan = { decision: tracingDecision, experimentAttempt };
  // The lock is taken before the first request, so a run is refused while it still costs
  // nothing, and held until everything is written.
  const locked = await withPlanLock(args.folder, async () => {
    const oldTraceRefusal = experimentAttempt === null ? null : await forgetWrittenTrace(args.folder);
    if (oldTraceRefusal !== null) {
      io.stderr.write(`${oldTraceRefusal}\n`);
      return EXIT_FAILED;
    }
    // Looked at under the lock, so that `edit` and `check` cannot come in between.
    const reason = args.replace ? null : await whyNotReplacePlan(args.folder);
    if (reason !== null) {
      io.stderr.write(`${printableSentence(reason)} ${HOW_TO_REPLACE} Nothing was sent or written.\n`);
      return EXIT_FAILED;
    }
    return mode.kind === 'stand-in'
      ? runStandInMode(args, deck, settings, io, environment, tracingPlan)
      : runConfirmedMode(args, mode.digest, deck, settings, io, environment, tracingPlan);
  });
  if (!locked.ok) {
    io.stderr.write(`${locked.issue.message}\n`);
    return EXIT_FAILED;
  }
  return locked.value;
}
