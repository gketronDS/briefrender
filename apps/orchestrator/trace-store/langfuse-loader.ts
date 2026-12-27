// Posts one saved trace file to Langfuse, byte for byte as it was saved, and sorts the answer
// into what the collector does next.
import { z } from 'zod';
import { findAnswerProblem, langfuseTraceEndpoint } from '../gateway/langfuse-exporter.ts';
import type { LangfuseSettings } from '../gateway/langfuse-setup.ts';
import { readAtMost } from './trace-store.ts';

export type LoadOutcome =
  | { kind: 'loaded' }
  // Remembered, and never sent again.
  | { kind: 'rejected'; reason: string }
  | { kind: 'not-a-trace-file' }
  // Sent again in a later round. `mayBeTheFile`: Langfuse may be failing at this one file only.
  | { kind: 'try-later'; cause: 'unavailable' | 'misconfigured'; mayBeTheFile: boolean; message: string };

// Large files take the server a while. Too short a limit would give up on a file that then
// arrives after all, and send it again.
const POST_LIMIT_MS = 60_000;
const MAX_ANSWER_BYTES = 4 * 1024 * 1024;

// The statuses that are about this one file. Any other refusal, such as wrong keys (401) or a
// wrong address (404), would meet every file, so it must not mark one as rejected for good.
const FILE_REFUSED_STATUSES: readonly number[] = [400, 413, 422];

// Only what tells a trace file from any other JSON; Langfuse checks the rest.
const SpanSchema = z.object({ traceId: z.string(), spanId: z.string() });
const ScopeSpansSchema = z.object({ spans: z.array(SpanSchema) });
const ResourceSpansSchema = z.object({ scopeSpans: z.array(ScopeSpansSchema) });
const TraceFileSchema = z.object({ resourceSpans: z.array(ResourceSpansSchema) });

// How many spans the file holds, or 0 when it is not OTLP JSON.
function countSpans(bytes: Uint8Array): number {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch {
    return 0;
  }
  const parsed = TraceFileSchema.safeParse(value);
  if (!parsed.success) {
    return 0;
  }
  const scopes = parsed.data.resourceSpans.flatMap((resource) => resource.scopeSpans);
  return scopes.reduce((total, scope) => total + scope.spans.length, 0);
}

function misconfigured(message: string): LoadOutcome {
  return { kind: 'try-later', cause: 'misconfigured', mayBeTheFile: false, message };
}

function unavailable(mayBeTheFile: boolean, message: string): LoadOutcome {
  return { kind: 'try-later', cause: 'unavailable', mayBeTheFile, message };
}

function outcomeOfStatus(status: number, server: string): LoadOutcome {
  if (FILE_REFUSED_STATUSES.includes(status)) {
    return { kind: 'rejected', reason: `HTTP ${status}` };
  }
  if (status === 401 || status === 403) {
    return misconfigured(`Langfuse at ${server} did not accept the keys (HTTP ${status}).`);
  }
  if (status === 408 || status === 429 || status >= 500) {
    return unavailable(status >= 500, `Langfuse at ${server} cannot take traces right now (HTTP ${status}).`);
  }
  return misconfigured(`The server at ${server} does not take traces (HTTP ${status}); check LANGFUSE_BASE_URL.`);
}

function outcomeOfAnswer(answer: Uint8Array | 'too-large', spanCount: number, server: string): LoadOutcome {
  const problem = answer === 'too-large' ? undefined : findAnswerProblem(answer, spanCount);
  if (answer === 'too-large' || problem?.reason === 'not-langfuse') {
    return misconfigured(`The answer from ${server} was not one a Langfuse server gives; check LANGFUSE_BASE_URL.`);
  }
  // The rest of the file was recorded, so sending it again would record that part twice.
  return problem === undefined ? { kind: 'loaded' } : { kind: 'rejected', reason: `${problem.lostCount} of its ${spanCount} records` };
}

export async function loadTraceFile(bytes: Uint8Array, settings: LangfuseSettings, send: typeof fetch): Promise<LoadOutcome> {
  const spanCount = countSpans(bytes);
  if (spanCount === 0) {
    return { kind: 'not-a-trace-file' };
  }
  const { url, headers } = langfuseTraceEndpoint(settings);
  const server = settings.baseUrl;
  try {
    const response = await send(url, {
      method: 'POST',
      headers,
      body: Buffer.from(bytes),
      // A redirect could lead to a server the owner did not name.
      redirect: 'manual',
      signal: AbortSignal.timeout(POST_LIMIT_MS),
    });
    if (response.status < 200 || response.status > 299) {
      await response.body?.cancel();
      return outcomeOfStatus(response.status, server);
    }
    const answer = response.body === null ? new Uint8Array() : await readAtMost(response.body, MAX_ANSWER_BYTES);
    return outcomeOfAnswer(answer, spanCount, server);
  } catch {
    // The reason is not shown: fetch can quote a header in it.
    // A file can also make a server break off or answer too late.
    return unavailable(true, `Langfuse at ${server} could not be reached or did not answer.`);
  }
}
