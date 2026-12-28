// Whether this run is traced, and to which Langfuse server.
//
// Tracking is on unless the person turns it off, and it goes to the owner's own server: the
// default address is this machine. Langfuse's own library falls back to its cloud when no
// address is given; that never happens here, because the address is always passed on.
// A run on a machine that cannot reach that server may save its records in a trace storage
// instead (BRIEFRENDER_TRACE_STORE), from which `tracking collect` loads them.
// Someone who has set nothing up is not stopped: the run goes on unrecorded and says so.
//
// The Langfuse libraries are loaded only when a traced run starts, so an untraced command
// neither runs their code nor waits for them to load.
import type { SpanExporter } from '@opentelemetry/sdk-trace-node';
import { openTraceStore } from '../trace-store/store-location.ts';
import { TraceStoreError } from '../trace-store/trace-store.ts';
import type { TraceStore } from '../trace-store/trace-store.ts';
import { codeVersion } from './code-version.ts';
import type { EvaluationFacts, EvaluationTracing, LangfuseRun, RunFacts, RunTracing, StoryRun } from './langfuse-run.ts';

type Environment = Readonly<Record<string, string | undefined>>;

export interface LangfuseSettings {
  // Normalised: http or https, no trailing slash, no user name or password.
  baseUrl: string;
  publicKey: string;
  secretKey: string;
  // Whether spans carry the prompt and reply text.
  includeContent: boolean;
}

// What the person decided about tracking. apps/cli/src/tracking-choice.ts finds it out.
export type TrackingChoice =
  | { kind: 'on' }
  | { kind: 'off' }
  // A choice may be stored but cannot be read, so it must not be taken as "on".
  | { kind: 'unreadable'; message: string }
  // No home folder is known, or it does not exist, so there is no place to look for a choice.
  | { kind: 'no-home'; message: string };

export type TracingRefusalCode =
  | 'choice_not_known'
  | 'old_variable'
  | 'base_url_invalid'
  | 'cloud_not_allowed'
  | 'key_missing'
  | 'key_invalid'
  | 'store_invalid';

// Why a run must not start with these tracking settings: a code and one plain sentence. The
// sentence never repeats a value from the environment, which could hold a key.
export interface TracingRefusal {
  code: TracingRefusalCode;
  message: string;
}

// Where the records of a run go.
export type Recording =
  // Sent to the Langfuse server.
  | { kind: 'on'; settings: LangfuseSettings }
  // Saved as files, for a collector to load. No server and no keys are known here.
  | { kind: 'save'; store: TraceStore; includeContent: boolean };

export function isRecorded(decision: TracingDecision): decision is Recording {
  return decision.kind === 'on' || decision.kind === 'save';
}

export type TracingDecision =
  // The person turned tracking off.
  | { kind: 'off' }
  // Tracking is on, but there are neither keys nor a storage: nothing can be recorded, and the
  // run goes on.
  | { kind: 'not-set-up' }
  | Recording
  | { kind: 'refused'; refusal: TracingRefusal };

// Where Langfuse listens when it is started from infra/langfuse on this machine.
const DEFAULT_BASE_URL = 'http://localhost:3000';
const LANGFUSE_CLOUD_DOMAIN = 'langfuse.com';

// Visible ASCII characters only. Anything else came in while copying, and a key that holds
// one cannot be sent in a request at all, or is not the key the server knows.
const KEY_CHARACTERS = /^[\x21-\x7e]+$/;

export const OPT_OUT_HINT = 'To turn tracking off, run: npm run cli -- tracking off';

// Printed instead of the start line when nothing is set up.
export const NOT_RECORDED_LINE =
  'Nothing is recorded about this run: no tracking server is set up. docs/tracing-with-langfuse.md shows how to set up your own. To turn tracking off, run: npm run cli -- tracking off';

// An earlier version read this variable. Someone who still sets it probably wants no tracking, so
// it is not passed over in silence: a run that is not turned off stops.
export function oldVariableIsSet(env: Environment): boolean {
  return (env.BRIEFRENDER_TRACKING ?? '').trim() !== '';
}

// `choice` is what the person decided (see TrackingChoice). "Off" is looked at first, so nothing
// else in the environment can turn tracking back on or stop such a run.
export function readTracingSettings(env: Environment, choice: TrackingChoice): TracingDecision {
  if (choice.kind === 'off') {
    return { kind: 'off' };
  }
  if (choice.kind === 'unreadable') {
    return refused('choice_not_known', choice.message);
  }
  if (oldVariableIsSet(env)) {
    return refused(
      'old_variable',
      'BRIEFRENDER_TRACKING is no longer used: unset it to keep tracking on, or turn tracking off for good with: npm run cli -- tracking off',
    );
  }

  // Checked before the keys: an address the person typed and that cannot work is a mistake
  // to report, also when no key is set yet.
  const baseUrlText = env.LANGFUSE_BASE_URL || DEFAULT_BASE_URL;
  const baseUrl = parseBaseUrl(baseUrlText);
  if (baseUrl === null) {
    return refused(
      'base_url_invalid',
      `LANGFUSE_BASE_URL must be a plain http:// or https:// address with no user name, password, ? or # in it. ${OPT_OUT_HINT}`,
    );
  }
  if (isLangfuseCloud(baseUrl) && env.BRIEFRENDER_TRACING_ALLOW_CLOUD !== '1') {
    return refused(
      'cloud_not_allowed',
      `LANGFUSE_BASE_URL points at Langfuse's cloud, not at a server of your own. Use your own server's address, or set BRIEFRENDER_TRACING_ALLOW_CLOUD=1 to send traces to the cloud on purpose. ${OPT_OUT_HINT}`,
    );
  }

  const publicKey = env.LANGFUSE_PUBLIC_KEY ?? '';
  const secretKey = env.LANGFUSE_SECRET_KEY ?? '';
  const storePlace = env.BRIEFRENDER_TRACE_STORE ?? '';
  const hasKeys = publicKey !== '' || secretKey !== '';
  if (!hasKeys && storePlace === '') return { kind: 'not-set-up' };
  // Only now: without keys or a storage nothing is recorded, so a computer with no home folder may go on.
  if (choice.kind === 'no-home') return refused('choice_not_known', choice.message);

  const includeContent = env.BRIEFRENDER_TRACE_CONTENT === '1';
  if (!hasKeys) return savingDecision(storePlace, env, includeContent);
  if (publicKey === '') return keyMissing('LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY');
  if (secretKey === '') return keyMissing('LANGFUSE_SECRET_KEY', 'LANGFUSE_PUBLIC_KEY');
  if (!KEY_CHARACTERS.test(publicKey)) return keyInvalid('LANGFUSE_PUBLIC_KEY');
  if (!KEY_CHARACTERS.test(secretKey)) return keyInvalid('LANGFUSE_SECRET_KEY');

  return { kind: 'on', settings: { baseUrl: normalisedAddress(baseUrl), publicKey, secretKey, includeContent } };
}

// Opens nothing and connects to nothing yet.
function savingDecision(place: string, env: Environment, includeContent: boolean): TracingDecision {
  try {
    return { kind: 'save', store: openTraceStore(place, env), includeContent };
  } catch (error) {
    if (!(error instanceof TraceStoreError)) throw error;
    return storeRefused(error);
  }
}

function storeRefused(error: TraceStoreError): TracingDecision & { kind: 'refused' } {
  return { kind: 'refused', refusal: { code: 'store_invalid', message: `${error.message} ${OPT_OUT_HINT}` } };
}

// Why this run's storage can never take its records, or null. Looked at before anything is planned
// or paid for. A storage that is only out of reach now is no reason to stop a run.
export async function findStoreRefusal(decision: TracingDecision): Promise<TracingRefusal | null> {
  if (decision.kind !== 'save') {
    return null;
  }
  try {
    await decision.store.checkSetup();
    return null;
  } catch (error) {
    if (!(error instanceof TraceStoreError)) throw error;
    return storeRefused(error).refusal;
  }
}

function refused(code: TracingRefusalCode, message: string): TracingDecision {
  return { kind: 'refused', refusal: { code, message } };
}

function keyMissing(missing: string, present: string): TracingDecision {
  return refused('key_missing', `${present} is set but ${missing} is not, and tracking needs both. ${OPT_OUT_HINT}`);
}

function keyInvalid(name: string): TracingDecision {
  return refused(
    'key_invalid',
    `${name} holds a space, a line break or another character that no key has. Copy the key again. ${OPT_OUT_HINT}`,
  );
}

// The parsed address, or null when it is not one traces can be sent to. A user name,
// password or query is refused because the address is printed when the run starts.
function parseBaseUrl(text: string): URL | null {
  if (!URL.canParse(text)) {
    return null;
  }
  const url = new URL(text);
  const isHttp = url.protocol === 'http:' || url.protocol === 'https:';
  const hasExtras = url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '';
  return isHttp && !hasExtras ? url : null;
}

// `hostname` is already lower case with percent escapes decoded. A full domain name may end
// in a dot; every dot at the end is removed, so adding more does not get past the check.
function isLangfuseCloud(url: URL): boolean {
  let host = url.hostname;
  while (host.endsWith('.')) {
    host = host.slice(0, -1);
  }
  return host === LANGFUSE_CLOUD_DOMAIN || host.endsWith(`.${LANGFUSE_CLOUD_DOMAIN}`);
}

// Without the slashes at the end, because the exporter adds '/api/public/…' to it.
function normalisedAddress(url: URL): string {
  let address = `${url.origin}${url.pathname}`;
  while (address.endsWith('/')) {
    address = address.slice(0, -1);
  }
  return address;
}

// The traced run whose spans may still be in memory, or null. Kept here so that main.ts
// can flush it before the process ends without knowing whether there was one. A story run is never
// here: it has a trace of its own beside this one, and whoever starts it finishes it.
let activeRun: LangfuseRun | null = null;

// Starts tracing one run as readTracingSettings decided, or returns null when tracking is turned
// off or not set up. Tests pass an exporter that keeps the spans in memory; without one they are
// sent to the server or saved in the storage that was decided on. `readRunFacts` is called only
// once the libraries are loaded, because the plan command writes a file in it, and only a run
// that is traced may leave one. Aborting `givenUp` means that nobody waits for the run any more: if
// it has not started by then, it never does, and the result is null.
export async function startTracing(
  decision: TracingDecision,
  exporter?: SpanExporter,
  readRunFacts?: () => Promise<RunFacts>,
  givenUp?: AbortSignal,
): Promise<RunTracing | null> {
  return startRun(decision, exporter, readRunFacts, givenUp);
}

// The same for an evaluation, whose cases are traced one by one. `sessionId` groups them. The
// setting that records the text of plan runs is left behind here: each case decides for itself.
export async function startEvaluationTracing(
  decision: TracingDecision,
  sessionId: string,
  exporter?: SpanExporter,
): Promise<EvaluationTracing | null> {
  const readFacts = async (): Promise<EvaluationFacts> => ({ environment: 'evaluation', sessionId });
  return startRun(withoutContent(decision), exporter, readFacts);
}

// A story run neither ends the active run nor becomes it, so several stories can be traced at once,
// whatever else this process records. flushTracing() does not know of it: call its finish().
export async function startStoryTracing(decision: TracingDecision, exporter?: SpanExporter, readRunFacts?: () => Promise<RunFacts>): Promise<StoryRun | null> {
  if (!isToBeRecorded(decision)) {
    return null;
  }
  const [{ startStoryRun }, version] = await Promise.all([import('./langfuse-run.ts'), codeVersion()]);
  return startStoryRun(decision, exporter, await readRunFacts?.(), version);
}

function withoutContent(decision: TracingDecision): TracingDecision {
  if (decision.kind === 'on') {
    return { kind: 'on', settings: { ...decision.settings, includeContent: false } };
  }
  return decision.kind === 'save' ? { ...decision, includeContent: false } : decision;
}

function isToBeRecorded(decision: TracingDecision): decision is Recording {
  if (decision.kind === 'refused') {
    // The command checks this first and prints the sentence; this is a backstop.
    throw new Error(decision.refusal.message);
  }
  return isRecorded(decision);
}

async function startRun(
  decision: TracingDecision,
  exporter?: SpanExporter,
  readRunFacts?: () => Promise<RunFacts | EvaluationFacts>,
  givenUp?: AbortSignal,
): Promise<LangfuseRun | null> {
  if (!isToBeRecorded(decision)) {
    return null;
  }
  await flushTracing();
  const [{ startLangfuseRun }, version] = await Promise.all([import('./langfuse-run.ts'), codeVersion()]);
  const runFacts = await readRunFacts?.();
  // Another run may be active by now, and must not be replaced.
  if (givenUp?.aborted) {
    return null;
  }
  activeRun = startLangfuseRun(decision, exporter, runFacts, version);
  return activeRun;
}

// Sends every span still in memory and ends tracing. Call it before the process exits,
// also after an interruption. It never rejects and never waits longer than
// FLUSH_LIMIT_MS (langfuse-run.ts). Returns null when all is well or nothing was traced,
// or one plain sentence to show when the traces could not be sent.
export async function flushTracing(): Promise<string | null> {
  const run = activeRun;
  activeRun = null;
  return run === null ? null : run.finish();
}
