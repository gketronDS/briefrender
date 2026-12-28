// The `evaluate` command: run a dataset of planning cases for free, preview what a real run
// would cost, or copy the cases to the owner's own Langfuse. It has no way to spend money.
import { randomUUID } from 'node:crypto';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { SpanExporter } from '@opentelemetry/sdk-trace-node';
import { LONG_TEXT, printableLine, printableSentence, quoted } from '../../../packages/contracts/src/printable-text.ts';
import { fileErrorCode } from '../../media-executor/src/brief-deck/safe-file.ts';
import { writeFileAtomically } from '../../media-executor/src/job-files.ts';
import { tracingVariablesSet } from '../director/director-graph.ts';
import { createFreeStandInGateway } from '../director/free-stand-in.ts';
import type { EvaluationTracing } from '../gateway/langfuse-run.ts';
import { OPT_OUT_HINT, findStoreRefusal, readTracingSettings, startEvaluationTracing } from '../gateway/langfuse-setup.ts';
import type { Recording, TracingDecision, TrackingChoice } from '../gateway/langfuse-setup.ts';
import { MACHINERY_CHECKS } from './checks.ts';
import { DATASETS_FOLDER, loadDataset } from './load-dataset.ts';
import type { Dataset } from './load-dataset.ts';
import { previewDataset, previewLines } from './preview-dataset.ts';
import { pushDataset } from './push-dataset.ts';
import { resultLines, resultsJson } from './results.ts';
import { runDataset } from './run-dataset.ts';
import type { CaseRun } from './run-dataset.ts';
import { permissionToRecordText } from './text-permission.ts';

export interface EvaluationIo {
  stdout: { write(text: string): unknown };
  stderr: { write(text: string): unknown };
}

// What the command may read from the outside world; tests pass their own.
export interface EvaluationEnvironment {
  env: Readonly<Record<string, string | undefined>>;
  // What the person decided about tracking. It covers everything that goes to Langfuse.
  trackingChoice: TrackingChoice;
  // Used by --push alone.
  fetch: typeof fetch;
  resultsFolder: string;
  now: () => Date;
  // Where a traced run's spans go instead of the server in the settings. Only tests set it. The
  // caller sends the spans with flushTracing().
  traceExporter?: SpanExporter;
}

const USAGE_LINE = 'Usage: npm run evaluate -- <dataset name or folder> (--stand-in | --preview | --push)';
const NO_PAID_MODE =
  'There is no paid mode: evaluation runs must go through Message Batches after the owner approves the price, and that is not built.';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

const PLAIN_NAME = /^[a-z0-9][a-z0-9-]*$/;

type Mode = 'stand-in' | 'preview' | 'push';

// Flags someone may try in order to start a real run; `plan` has the first one.
const PAID_FLAG = /^--(confirm-cost|paid|live|real)(=|$)/;

function parseArguments(argv: string[]): { dataset: string; mode: Mode } | null {
  const flag = { type: 'boolean' } as const;
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { 'stand-in': flag, preview: flag, push: flag } });
  } catch {
    return null;
  }
  const [dataset] = parsed.positionals;
  const modes = Object.keys(parsed.values) as Mode[];
  const [mode] = modes;
  if (parsed.positionals.length !== 1 || dataset === undefined || dataset.trim() === '' || modes.length !== 1 || mode === undefined) {
    return null;
  }
  return { dataset, mode };
}

export async function runEvaluateCommand(argv: string[], io: EvaluationIo, environment: EvaluationEnvironment): Promise<number> {
  if (argv.some((word) => PAID_FLAG.test(word))) {
    io.stderr.write(`${NO_PAID_MODE}\n`);
    return EXIT_USAGE;
  }
  const args = parseArguments(argv);
  if (args === null) {
    io.stderr.write(`${USAGE_LINE}\n`);
    return EXIT_USAGE;
  }

  const folder = await datasetFolder(args.dataset);
  if (folder === null) {
    io.stderr.write(`There is no dataset called ${quoted(args.dataset)}. For a folder of your own, write its path, such as ./${printableLine(args.dataset)}.\n`);
    return EXIT_FAILED;
  }
  const loading = await loadDataset(folder);
  if (loading.status === 'refused') {
    io.stderr.write(`Cannot use the dataset: ${loading.problems.length} problem(s) found. Nothing was run.\n`);
    printLines(io.stderr, loading.problems.map((problem) => `  ${printableSentence(problem)}`));
    return EXIT_FAILED;
  }

  switch (args.mode) {
    case 'stand-in':
      return runStandIn(loading.dataset, io, environment);
    case 'preview':
      return runPreview(loading.dataset, io);
    case 'push':
      return runPush(loading.dataset, io, environment);
  }
}

// A plain name is a dataset of this repository; anything with a dot or a slash is a path.
async function datasetFolder(dataset: string): Promise<string | null> {
  if (!PLAIN_NAME.test(dataset)) {
    return dataset;
  }
  const names = await readdir(DATASETS_FOLDER);
  return names.includes(dataset) ? join(DATASETS_FOLDER, dataset) : null;
}

function printLines(stream: EvaluationIo['stdout'], lines: string[]): void {
  for (const line of lines) {
    stream.write(`${line}\n`);
  }
}

// ── The three modes ──────────────────────────────────────────────────────────

async function runStandIn(dataset: Dataset, io: EvaluationIo, environment: EvaluationEnvironment): Promise<number> {
  const startedAt = environment.now();
  const decision = readTracingSettings(environment.env, environment.trackingChoice);
  const refusal = tracingRefusal(decision, environment.env);
  if (refusal !== null) {
    io.stderr.write(`${refusal} Nothing was run.\n`);
    return EXIT_FAILED;
  }
  const storeRefusal = await findStoreRefusal(decision);
  if (storeRefusal !== null) {
    io.stderr.write(`${printableSentence(storeRefusal.message)} Nothing was run.\n`);
    return EXIT_FAILED;
  }
  const tracing = await startTracedEvaluation(dataset, decision, io, environment.traceExporter);
  const gateway = createFreeStandInGateway();
  const runs = await runDataset(dataset, gateway, tracing);
  printLines(io.stdout, resultLines(gateway.name, runs));

  // The time in the name, so that no run replaces the results of an earlier one.
  const time = startedAt.toISOString().replace(/[-:.]/g, '');
  const { id, version } = dataset.manifest;
  const path = join(environment.resultsFolder, `${id}-v${version}-${gateway.name}-${time}.json`);
  const results = resultsJson(dataset, gateway.name, runs, startedAt);
  try {
    await mkdir(environment.resultsFolder, { recursive: true });
    await writeFileAtomically(path, `${JSON.stringify(results, null, 2)}\n`);
  } catch (error) {
    const code = fileErrorCode(error);
    if (code === null) throw error;
    io.stderr.write(`Cannot write output: ${printableLine(path, LONG_TEXT)} (${code})\n`);
    return EXIT_FAILED;
  }
  io.stdout.write(`Wrote ${printableLine(path, LONG_TEXT)}\n`);
  return runs.every(machineryWorked) ? EXIT_OK : EXIT_FAILED;
}

// The sentence that stops a run which would be traced in a way nobody asked for, or null.
function tracingRefusal(decision: TracingDecision, env: EvaluationEnvironment['env']): string | null {
  if (decision.kind === 'refused') {
    return decision.refusal.message;
  }
  // A traced case runs in LangGraph, which would send its own trace to LangSmith as well.
  const langSmithVariable = tracingVariablesSet(env)[0];
  if (isRecorded(decision) && langSmithVariable !== undefined) {
    return `LangSmith tracing is turned on (${langSmithVariable}), which would send the cases to LangSmith. Unset it and run again.`;
  }
  return null;
}

function isRecorded(decision: TracingDecision): decision is Recording {
  return decision.kind === 'on' || decision.kind === 'save';
}

// Starts tracing and says where the trace goes. Null, and not a word, when tracking is turned
// off or not set up: the results file holds everything then as well.
async function startTracedEvaluation(
  dataset: Dataset,
  decision: TracingDecision,
  io: EvaluationIo,
  exporter?: SpanExporter,
): Promise<EvaluationTracing | null> {
  if (!isRecorded(decision)) {
    return null;
  }
  const sessionId = randomUUID();
  const tracing = await startEvaluationTracing(decision, sessionId, exporter);
  const address = printableLine(decision.kind === 'on' ? decision.settings.baseUrl : decision.store.address, LONG_TEXT);
  const whatIsDone = decision.kind === 'on' ? 'Tracing this evaluation' : 'Saving the trace of this evaluation';
  printLines(io.stdout, [
    `${whatIsDone} to ${address} (environment "evaluation", session ${sessionId}). ${OPT_OUT_HINT}`,
    recordedTextLine(dataset, address),
  ]);
  return tracing;
}

function recordedTextLine(dataset: Dataset, address: string): string {
  const caseCount = dataset.cases.length;
  const recordedCount = dataset.cases.filter((item) => permissionToRecordText(item) !== null).length;
  if (recordedCount === 0) {
    return "No prompt or reply text is recorded: that is done only for made-up or public cases in this repository's own datasets folder.";
  }
  const others = recordedCount === caseCount ? '' : ' No text of the other cases is recorded.';
  return `The full prompts and replies of ${recordedCount} of ${caseCount} case(s) are recorded at ${address}, because these cases are made up or public and belong to this repository.${others}`;
}

// Failed content checks are expected of the stand-in, so they do not fail the command. A case
// that could not run, or a plan that is broken, does.
function machineryWorked({ outcome }: CaseRun): boolean {
  if (outcome.status === 'could_not_run') {
    return false;
  }
  const machineryChecks = outcome.checks.filter(({ check }) => (MACHINERY_CHECKS as readonly string[]).includes(check));
  return machineryChecks.every((check) => check.outcome === 'passed');
}

async function runPreview(dataset: Dataset, io: EvaluationIo): Promise<number> {
  const preview = await previewDataset(dataset.cases);
  printLines(io.stdout, previewLines(preview));
  return preview.cases.every((item) => item.status === 'previewed') ? EXIT_OK : EXIT_FAILED;
}

async function runPush(dataset: Dataset, io: EvaluationIo, environment: EvaluationEnvironment): Promise<number> {
  const decision = readTracingSettings(environment.env, environment.trackingChoice);
  if (decision.kind !== 'on') {
    io.stderr.write(`${pushRefusal(decision)} Nothing was sent.\n`);
    return EXIT_FAILED;
  }
  const { settings } = decision;
  const outcome = await pushDataset(dataset, settings, environment.fetch);
  if (outcome.status === 'failed') {
    const progress = `${outcome.pushedCount} of ${dataset.cases.length} cases were pushed; pushing again is safe.`;
    io.stderr.write(`${printableSentence(outcome.message)} ${progress}\n`);
    return EXIT_FAILED;
  }
  const { id } = dataset.manifest;
  io.stdout.write(`Pushed ${outcome.count} case(s) to the dataset "${id}" at ${printableLine(settings.baseUrl, LONG_TEXT)}. Pushing again changes them in place.\n`);
  return EXIT_OK;
}

function pushRefusal(decision: Exclude<ReturnType<typeof readTracingSettings>, { kind: 'on' }>): string {
  switch (decision.kind) {
    case 'off':
      return 'Tracking is turned off, and that also turns off pushing to Langfuse.';
    case 'not-set-up':
      return 'No Langfuse server is set up: LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY are not set. See docs/tracing-with-langfuse.md.';
    case 'save':
      return 'Records are only saved here, and a dataset has to reach a Langfuse server: set LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY. See docs/tracing-with-langfuse.md.';
    case 'refused':
      return decision.refusal.message;
  }
}
