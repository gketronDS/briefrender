// Requests to the public API of the owner's own Langfuse server. They are made here and not by
// Langfuse's client, which would follow a redirect with the text it sends and try a failed request
// again. The addresses and fields are those of @langfuse/core 6.2.0.
import { readBoundedText } from '../sources/github/read-body.ts';
import type { LangfuseSettings, TracingDecision } from './langfuse-setup.ts';

const REQUEST_TIMEOUT_MS = 15_000;
// The server answers with the item it stored, so an answer can be as large as a case.
const MAX_ANSWER_BYTES = 4_000_000;

// A sentence that can be shown: it never holds a key or anything the server wrote.
export class LangfuseRequestError extends Error {}

// The server's JSON answer, or null when it answered that there is no such thing (404).
export async function requestLangfuse(method: 'GET' | 'POST', path: string, body: unknown, settings: LangfuseSettings, fetchFunction: typeof fetch): Promise<unknown> {
  const { baseUrl, publicKey, secretKey } = settings;
  const keyPair = Buffer.from(`${publicKey}:${secretKey}`).toString('base64');
  let response: Response;
  try {
    response = await fetchFunction(`${baseUrl}${path}`, {
      method,
      headers: { Authorization: `Basic ${keyPair}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      // A redirect is an answer like any other here, and never followed.
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new LangfuseRequestError(`The Langfuse server at ${baseUrl} could not be reached.`);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 404 && method === 'GET') {
      return null;
    }
    const isAboutKeys = response.status === 401 || response.status === 403;
    const reason = isAboutKeys ? `did not accept the keys (HTTP ${response.status})` : `answered with HTTP ${response.status}`;
    throw new LangfuseRequestError(`The Langfuse server at ${baseUrl} ${reason}.`);
  }
  try {
    return JSON.parse(await readBoundedText(response, MAX_ANSWER_BYTES));
  } catch {
    throw notLangfuse(baseUrl);
  }
}

// Another program on that address may also answer with status 200, so the answer must name what
// was sent.
export function requireField(answer: unknown, field: 'id' | 'name', expected: string | undefined, settings: LangfuseSettings): void {
  const isExpected = typeof answer === 'object' && answer !== null && (answer as Record<string, unknown>)[field] === expected;
  if (!isExpected) {
    throw notLangfuse(settings.baseUrl);
  }
}

export function notLangfuse(baseUrl: string): LangfuseRequestError {
  return new LangfuseRequestError(`What ${baseUrl} sent back is not the answer of a Langfuse server.`);
}

// Why nothing can be sent. `what` is what the person wanted to send, such as "a dataset".
export function whyNothingIsSent(decision: Exclude<TracingDecision, { kind: 'on' }>, what: string): string {
  switch (decision.kind) {
    case 'off':
      return 'Tracking is turned off, and that also turns off pushing to Langfuse.';
    case 'not-set-up':
      return 'No Langfuse server is set up: LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY are not set. See docs/tracing-with-langfuse.md.';
    case 'save':
      return `Records are only saved here, and ${what} has to reach a Langfuse server: set LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY. See docs/tracing-with-langfuse.md.`;
    case 'refused':
      return decision.refusal.message;
  }
}
