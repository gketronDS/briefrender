// The `tracking collect` command: loads the trace files that runs on another machine have saved
// into the Langfuse server of this one. Once, or with --watch about every minute until Ctrl-C.
// See docs/collecting-traces.md.
import { constants, homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { OPT_OUT_HINT, readTracingSettings } from '../../orchestrator/gateway/langfuse-setup.ts';
import type { LangfuseSettings } from '../../orchestrator/gateway/langfuse-setup.ts';
import { collectOnce, otherNamesSentence } from '../../orchestrator/trace-store/collect-traces.ts';
import type { CollectorParts, RoundProblem, RoundResult } from '../../orchestrator/trace-store/collect-traces.ts';
import { CollectorStateError, openCollectorState } from '../../orchestrator/trace-store/collector-state.ts';
import { openTraceStore } from '../../orchestrator/trace-store/store-location.ts';
import { TraceStoreError } from '../../orchestrator/trace-store/trace-store.ts';
import type { CliIo } from './cli.ts';
import type { InterruptSignal, PlanEnvironment } from './plan-command.ts';
import { readTrackingChoice } from './tracking-choice.ts';
import { TRACKING_COLLECT_USAGE_LINE } from './tracking-command.ts';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;
// Two states that are normal and pass, so that a script can tell them from a failure.
export const EXIT_STORAGE_SIGNED_OUT = 3;
export const EXIT_LANGFUSE_UNAVAILABLE = 4;

const WATCH_EVERY_MS = 60_000;

export type TrackingCollectEnvironment = Pick<PlanEnvironment, 'env' | 'fetch' | 'onInterrupt'>;

type Say = (stream: 'stdout' | 'stderr', sentence: string) => void;

// argv is what follows 'tracking collect'. Null for bad usage.
function parseArguments(argv: string[], env: TrackingCollectEnvironment['env']): { place: string; watch: boolean } | null {
  try {
    const { positionals, values } = parseArgs({ args: argv, allowPositionals: true, options: { watch: { type: 'boolean' } } });
    const place = positionals[0] ?? env.BRIEFRENDER_TRACE_STORE ?? '';
    const isUsable = positionals.length <= 1 && place.trim() !== '';
    return isUsable ? { place, watch: values.watch === true } : null;
  } catch {
    // parseArgs throws on an unknown option.
    return null;
  }
}

// The same checks as for a run that sends its traces itself: the person's choice, the keys, and
// no cloud unless it was allowed.
async function readLangfuseSettings(env: TrackingCollectEnvironment['env']): Promise<LangfuseSettings | { refusal: string }> {
  const choice = await readTrackingChoice(env);
  if (choice.kind === 'no-home') {
    return { refusal: choice.message };
  }
  const decision = readTracingSettings(env, choice);
  switch (decision.kind) {
    case 'on':
      return decision.settings;
    case 'off':
      return { refusal: 'Tracking is turned off, so no traces are collected.' };
    case 'not-set-up':
    // The storage alone is enough for a run that saves its records, but not for loading them.
    case 'save':
      return { refusal: 'No keys for Langfuse are set; set LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY to those of your project.' };
    case 'refused':
      // The hint is about a single plan run and means nothing here.
      return { refusal: decision.refusal.message.replace(OPT_OUT_HINT, '').trim() };
  }
}

// Where programs keep what they remember between runs, by the XDG convention.
function stateFolder(env: TrackingCollectEnvironment['env']): string {
  const configured = env.XDG_STATE_HOME ?? '';
  const home = isAbsolute(env.HOME ?? '') ? env.HOME! : homedir();
  const base = isAbsolute(configured) ? configured : join(home, '.local', 'state');
  return join(base, 'briefrender', 'trace-collector');
}

function loadedSentence(count: number): string {
  return count === 1 ? 'Loaded 1 new trace file.' : `Loaded ${count} new trace files.`;
}

function exitCodeOf(result: RoundResult): number {
  switch (result.problem?.cause) {
    case 'storage-signed-out':
      return EXIT_STORAGE_SIGNED_OUT;
    case 'langfuse-unavailable':
      return EXIT_LANGFUSE_UNAVAILABLE;
    case undefined:
      return result.setAside.length === 0 ? EXIT_OK : EXIT_FAILED;
    default:
      return EXIT_FAILED;
  }
}

async function runOnce(parts: CollectorParts, say: Say): Promise<number> {
  const result = await collectOnce(parts);
  say('stdout', loadedSentence(result.loadedCount));
  const otherNames = otherNamesSentence(result.otherNames);
  const notes = [...result.setAside, ...(otherNames === null ? [] : [otherNames]), ...(result.problem === null ? [] : [result.problem.message])];
  notes.forEach((note) => say('stderr', note));
  return exitCodeOf(result);
}

// Waits between rounds, so two never overlap. A state that lasts, such as an expired sign-in or
// a server that is off, is said once and not every minute.
async function watch(parts: CollectorParts, env: TrackingCollectEnvironment['env'], everyMs: number, say: Say): Promise<number> {
  let lastProblem: RoundProblem['message'] | null = null;
  let lastOtherNames: string | null = null;
  while (!parts.stop.aborted) {
    // Read again each time, so that turning tracking off also ends a collector that runs for weeks.
    const settings = await readLangfuseSettings(env);
    if ('refusal' in settings) {
      say('stderr', settings.refusal);
      return EXIT_FAILED;
    }
    const result = await collectOnce(parts);
    if (result.loadedCount > 0) {
      say('stdout', loadedSentence(result.loadedCount));
    }
    result.setAside.forEach((sentence) => say('stderr', sentence));

    const otherNames = otherNamesSentence(result.otherNames);
    if (otherNames !== null && otherNames !== lastOtherNames) {
      say('stderr', otherNames);
      lastOtherNames = otherNames;
    }
    const problem = result.problem?.message ?? null;
    if (problem !== null && problem !== lastProblem) {
      say('stderr', `${problem} Trying again every minute.`);
    }
    lastProblem = problem;
    // The wait ends early, with an error, on Ctrl-C.
    await wait(everyMs, undefined, { signal: parts.stop }).catch(() => {});
  }
  return EXIT_OK;
}

export async function runTrackingCollectCommand(
  argv: string[],
  io: CliIo,
  environment: TrackingCollectEnvironment,
  options: { watchEveryMs?: number } = {},
): Promise<number> {
  const say: Say = (stream, sentence) => io[stream].write(`${printableSentence(sentence)}\n`);
  const args = parseArguments(argv, environment.env);
  if (args === null) {
    io.stderr.write(`${TRACKING_COLLECT_USAGE_LINE}\n`);
    return EXIT_USAGE;
  }
  const settings = await readLangfuseSettings(environment.env);
  if ('refusal' in settings) {
    say('stderr', settings.refusal);
    return EXIT_FAILED;
  }

  const stopper = new AbortController();
  let heardSignal: InterruptSignal | null = null;
  const stopListening = environment.onInterrupt?.((signal) => {
    heardSignal ??= signal;
    stopper.abort();
  });
  try {
    const store = openTraceStore(args.place, environment.env);
    const state = openCollectorState(stateFolder(environment.env), store.address, settings.baseUrl);
    const parts: CollectorParts = { store, state, settings, fetch: environment.fetch, stop: stopper.signal };
    return await state.whileLocked(async () => {
      say('stdout', `Loading traces from ${store.address} into ${settings.baseUrl}.`);
      say('stdout', `The list of files already loaded is ${state.path}`);
      if (args.watch) {
        say('stdout', 'Looking for new traces every minute; press Ctrl-C to end.');
        return watch(parts, environment.env, options.watchEveryMs ?? WATCH_EVERY_MS, say);
      }
      const exitCode = await runOnce(parts, say);
      return heardSignal === null ? exitCode : 128 + constants.signals[heardSignal];
    });
  } catch (error) {
    if (!(error instanceof TraceStoreError) && !(error instanceof CollectorStateError)) throw error;
    say('stderr', error.message);
    return EXIT_FAILED;
  } finally {
    stopListening?.();
  }
}
