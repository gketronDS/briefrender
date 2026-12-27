// Whether this run is traced, and to which Langfuse server.
//
// Tracking is on unless the person turns it off, and it goes to the owner's own server: the
// default address is this machine. Langfuse's own library falls back to its cloud when no
// address is given; that never happens here, because the address is always passed on.
// Someone who has set nothing up is not stopped: the run goes on unrecorded and says so.
//
// The Langfuse libraries are loaded only when a traced run starts, so an untraced command
// neither runs their code nor waits for them to load.
import type { SpanExporter } from '@opentelemetry/sdk-trace-node';
import type { LangfuseRun, RunTracing } from './langfuse-run.ts';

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
  // No home folder is known, so there is no place to look for a choice.
  | { kind: 'no-home'; message: string };

export type TracingRefusalCode =
  | 'unknown_tracking_value'
  | 'base_url_invalid'
  | 'cloud_not_allowed'
  | 'key_missing'
  | 'key_invalid';

// Why a run must not start with these tracking settings: a code and one plain sentence. The
// sentence never repeats a value from the environment, which could hold a key.
export interface TracingRefusal {
  code: TracingRefusalCode;
  message: string;
}

export type TracingDecision =
  // The person turned tracking off.
  | { kind: 'off' }
  // Tracking is on, but there are no keys: nothing can be recorded, and the run goes on.
  | { kind: 'not-set-up' }
  | { kind: 'on'; settings: LangfuseSettings }
  | { kind: 'refused'; refusal: TracingRefusal };

// Where Langfuse listens when it is started from infra/langfuse on this machine.
const DEFAULT_BASE_URL = 'http://localhost:3000';
const LANGFUSE_CLOUD_DOMAIN = 'langfuse.com';

const OFF_SPELLINGS: readonly string[] = ['off', '0', 'false', 'no'];
const ON_SPELLINGS: readonly string[] = ['', 'on', '1', 'true', 'yes'];

// Visible ASCII characters only. Anything else came in while copying, and a key that holds
// one cannot be sent in a request at all, or is not the key the server knows.
const KEY_CHARACTERS = /^[\x21-\x7e]+$/;

export const OPT_OUT_HINT = 'To run without tracking, add --no-tracking or set BRIEFRENDER_TRACKING=off.';

// Printed instead of the start line when nothing is set up.
export const NOT_RECORDED_LINE =
  'Nothing is recorded about this run: no tracking server is set up. docs/tracing-with-langfuse.md shows how to set up your own. To turn tracking off, add --no-tracking or set BRIEFRENDER_TRACKING=off.';

// An opt-out always wins, whichever variable it is in.
function readTrackingChoice(env: Environment): 'on' | 'off' | 'not-understood' {
  // DO_NOT_TRACK is shared by many programs and is normally 1. Any value that does not
  // clearly say "no" counts as an opt-out.
  const doNotTrack = normalisedWord(env.DO_NOT_TRACK);
  if (doNotTrack !== '' && !OFF_SPELLINGS.includes(doNotTrack)) {
    return 'off';
  }
  const tracking = normalisedWord(env.BRIEFRENDER_TRACKING);
  if (OFF_SPELLINGS.includes(tracking)) {
    return 'off';
  }
  return ON_SPELLINGS.includes(tracking) ? 'on' : 'not-understood';
}

function normalisedWord(value: string | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

export function readTracingSettings(env: Environment): TracingDecision {
  const choice = readTrackingChoice(env);
  if (choice === 'off') {
    return { kind: 'off' };
  }
  if (choice === 'not-understood') {
    return refused(
      'unknown_tracking_value',
      'BRIEFRENDER_TRACKING is set to a value that is not understood. Set it to off to turn tracking off, or unset it.',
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
  if (publicKey === '' && secretKey === '') return { kind: 'not-set-up' };
  if (publicKey === '') return keyMissing('LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY');
  if (secretKey === '') return keyMissing('LANGFUSE_SECRET_KEY', 'LANGFUSE_PUBLIC_KEY');
  if (!KEY_CHARACTERS.test(publicKey)) return keyInvalid('LANGFUSE_PUBLIC_KEY');
  if (!KEY_CHARACTERS.test(secretKey)) return keyInvalid('LANGFUSE_SECRET_KEY');

  const includeContent = env.BRIEFRENDER_TRACE_CONTENT === '1';
  return { kind: 'on', settings: { baseUrl: normalisedAddress(baseUrl), publicKey, secretKey, includeContent } };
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
// can flush it before the process ends without knowing whether there was one.
let activeRun: LangfuseRun | null = null;

// Starts tracing one run, or returns null when it is turned off or not set up. Tests pass an exporter that
// keeps the spans in memory; without one they are sent to the server in the settings.
export async function startTracing(env: Environment, exporter?: SpanExporter): Promise<RunTracing | null> {
  const decision = readTracingSettings(env);
  if (decision.kind === 'off' || decision.kind === 'not-set-up') {
    return null;
  }
  if (decision.kind === 'refused') {
    // The command checks this first and prints the sentence; this is a backstop.
    throw new Error(decision.refusal.message);
  }
  await flushTracing();
  const { startLangfuseRun } = await import('./langfuse-run.ts');
  activeRun = startLangfuseRun(decision.settings, exporter);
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
