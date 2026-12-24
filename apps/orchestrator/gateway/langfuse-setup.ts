// Whether this run is traced, and to which Langfuse server.
//
// Tracing is off unless BRIEFRENDER_TRACING=langfuse. The server's address has no default,
// although Langfuse's own library falls back to its cloud when none is given: a trace can
// carry the deck's text, so it goes only to a server the owner named.

type Environment = Readonly<Record<string, string | undefined>>;

export interface LangfuseSettings {
  // Normalised: http or https, no trailing slash, no user name or password.
  baseUrl: string;
  publicKey: string;
  secretKey: string;
  // Whether spans carry the prompt and reply text.
  includeContent: boolean;
}

export type TracingRefusalCode =
  | 'unknown_tracing_target'
  | 'base_url_missing'
  | 'base_url_invalid'
  | 'key_missing';

// Why a run that asked for tracing must not start: a code and one plain sentence. The
// sentence never repeats a value from the environment, which could hold a key.
export interface TracingRefusal {
  code: TracingRefusalCode;
  message: string;
}

export type TracingDecision =
  | { kind: 'off' }
  | { kind: 'on'; settings: LangfuseSettings }
  | { kind: 'refused'; refusal: TracingRefusal };

export function readTracingSettings(env: Environment): TracingDecision {
  const target = env.BRIEFRENDER_TRACING ?? '';
  if (target === '') {
    return { kind: 'off' };
  }
  if (target !== 'langfuse') {
    return refused(
      'unknown_tracing_target',
      'BRIEFRENDER_TRACING is set to something other than langfuse. Set it to langfuse, or unset it to run without tracing.',
    );
  }

  const baseUrlText = env.LANGFUSE_BASE_URL ?? '';
  if (baseUrlText === '') {
    return refused(
      'base_url_missing',
      'Tracing is turned on but LANGFUSE_BASE_URL is not set. Set it to the address of your own Langfuse server, for example http://localhost:3000.',
    );
  }
  const baseUrl = parseBaseUrl(baseUrlText);
  if (baseUrl === null) {
    return refused(
      'base_url_invalid',
      'LANGFUSE_BASE_URL must be a plain http:// or https:// address with no user name, password, ? or # in it.',
    );
  }

  const publicKey = env.LANGFUSE_PUBLIC_KEY ?? '';
  const secretKey = env.LANGFUSE_SECRET_KEY ?? '';
  if (publicKey === '') return keyMissing('LANGFUSE_PUBLIC_KEY');
  if (secretKey === '') return keyMissing('LANGFUSE_SECRET_KEY');

  const includeContent = env.BRIEFRENDER_TRACE_CONTENT === '1';
  return { kind: 'on', settings: { baseUrl: normalisedAddress(baseUrl), publicKey, secretKey, includeContent } };
}

function refused(code: TracingRefusalCode, message: string): TracingDecision {
  return { kind: 'refused', refusal: { code, message } };
}

function keyMissing(name: string): TracingDecision {
  return refused(
    'key_missing',
    `Tracing is turned on but ${name} is not set. Create a project on your Langfuse server and copy its keys.`,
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

// Without the slashes at the end, because the exporter adds '/api/public/…' to it.
function normalisedAddress(url: URL): string {
  let address = `${url.origin}${url.pathname}`;
  while (address.endsWith('/')) {
    address = address.slice(0, -1);
  }
  return address;
}
