// How spans leave for the Langfuse server, and how many of them arrived.
//
// Langfuse's library would make this exporter itself, but then nobody can see a batch fail
// while the run goes on: only the last delivery reports its result. So the exporter is made
// here and wrapped in one that counts.
//
// The usual OTLPTraceExporter does not show what the server answered: any status 200 counts
// as delivered, even when the server rejected records or is another program altogether. So
// the exporter is put together here from the same parts, with one that keeps the answer.
import { LANGFUSE_SDK_VERSION } from '@langfuse/core';
import type { IOtlpExportDelegate } from '@opentelemetry/otlp-exporter-base';
import { createOtlpHttpExportDelegate, httpAgentFactoryFromOptions } from '@opentelemetry/otlp-exporter-base/node-http';
import { JsonTraceSerializer, TraceExporterMetricsHelper } from '@opentelemetry/otlp-transformer';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace-node';
import type { LangfuseSettings } from './langfuse-setup.ts';

// How long one attempt to deliver traces may take (Langfuse's own default).
const SEND_TIMEOUT_MS = 5_000;
// How many batches may be on their way at once (the library's default).
const CONCURRENT_BATCHES = 30;

type ExportDone = Parameters<SpanExporter['export']>[1];

// The server answered with status 200, and yet some or all of a batch was not recorded.
export class NotRecordedError extends Error {
  readonly reason: 'rejected' | 'not-langfuse';
  readonly lostCount: number;

  constructor(reason: 'rejected' | 'not-langfuse', lostCount: number) {
    super(reason);
    this.reason = reason;
    this.lostCount = lostCount;
  }
}

// Where a batch of traces is posted, and with which headers. They are the same as those of
// Langfuse's own exporter (@langfuse/otel 6.2.0); compare them when that package is updated.
export function langfuseTraceEndpoint(settings: LangfuseSettings): { url: string; headers: Record<string, string> } {
  const keyPair = Buffer.from(`${settings.publicKey}:${settings.secretKey}`).toString('base64');
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Basic ${keyPair}`,
    'x-langfuse-sdk-name': 'javascript',
    'x-langfuse-sdk-version': LANGFUSE_SDK_VERSION,
    'x-langfuse-public-key': settings.publicKey,
    'x-langfuse-ingestion-version': '4',
  };
  return { url: `${settings.baseUrl}/api/public/otel/v1/traces`, headers };
}

// Every option is given here, so no OTEL_EXPORTER_… variable is read: they may hold another
// service's address, key or certificates.
export function createLangfuseExporter(settings: LangfuseSettings): SpanExporter {
  const { url, headers } = langfuseTraceEndpoint(settings);
  const connection = {
    url,
    headers: async () => headers,
    agentFactory: httpAgentFactoryFromOptions({ keepAlive: true }),
    compression: 'none' as const,
    concurrencyLimit: CONCURRENT_BATCHES,
    timeoutMillis: SEND_TIMEOUT_MS,
  };
  return new LangfuseExporter(connection);
}

class LangfuseExporter implements SpanExporter {
  #sender: IOtlpExportDelegate<ReadableSpan[]>;
  // The answer to the batch that is being reported right now. The library reads an answer
  // and reports its batch without a pause in between, so two batches cannot be mixed up.
  #latestAnswer: Uint8Array | undefined;

  constructor(connection: Parameters<typeof createOtlpHttpExportDelegate>[0]) {
    const serializer = {
      serializeRequest: (spans: ReadableSpan[]) => JsonTraceSerializer.serializeRequest(spans),
      deserializeResponse: (answer: Uint8Array) => {
        this.#latestAnswer = answer;
        return {};
      },
    };
    // The name and the helper serve the library's own measurements, which are switched off by
    // the missing last argument.
    this.#sender = createOtlpHttpExportDelegate(
      connection,
      serializer,
      'otlp_http_span_exporter',
      TraceExporterMetricsHelper,
      undefined,
    );
  }

  export(spans: ReadableSpan[], done: ExportDone): void {
    this.#sender.export(spans, (result) => {
      // Undefined when nothing was answered, or the connection broke during the answer.
      const answer = this.#latestAnswer;
      this.#latestAnswer = undefined;
      // 0 is OpenTelemetry's ExportResultCode.SUCCESS, 1 is FAILED.
      const problem = result.code === 0 ? findAnswerProblem(answer, spans.length) : undefined;
      done(problem === undefined ? result : { code: 1, error: problem });
    });
  }

  forceFlush(): Promise<void> {
    return this.#sender.forceFlush();
  }

  shutdown(): Promise<void> {
    return this.#sender.shutdown();
  }
}

// What a server's answer to a batch says was lost, or undefined when it took everything.
// Langfuse answers with a JSON object. Another program that also answers with a JSON object
// cannot be told apart. The library stops reading an answer after 4 MB.
export function findAnswerProblem(answer: Uint8Array | undefined, sentCount: number): NotRecordedError | undefined {
  const reply = parseObject(new TextDecoder().decode(answer));
  if (reply === undefined) {
    return new NotRecordedError('not-langfuse', sentCount);
  }
  // OpenTelemetry's way to say that some records were rejected. Langfuse 4.105.0 does not
  // use it, but a proxy or a later version may.
  const { partialSuccess } = reply;
  const isPartial = typeof partialSuccess === 'object' && partialSuccess !== null && 'rejectedSpans' in partialSuccess;
  // The count is a 64-bit number, which JSON may carry as text.
  const rejectedCount = isPartial ? Number(partialSuccess.rejectedSpans) : 0;
  if (rejectedCount === 0) {
    return undefined;
  }
  const isPossible = Number.isInteger(rejectedCount) && rejectedCount > 0 && rejectedCount <= sentCount;
  return new NotRecordedError('rejected', isPossible ? rejectedCount : sentCount);
}

function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    const isObject = typeof value === 'object' && value !== null && !Array.isArray(value);
    return isObject ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

// Passes every batch on to `inner`, and remembers how many spans were delivered and why the
// latest batch that failed did.
export class CountingExporter implements SpanExporter {
  deliveredCount = 0;
  // Undefined while no batch has failed.
  lastFailure: { error: unknown } | undefined;
  #inner: SpanExporter;

  constructor(inner: SpanExporter) {
    this.#inner = inner;
  }

  export(spans: ReadableSpan[], done: ExportDone): void {
    this.#inner.export(spans, (result) => {
      if (result.code === 0) {
        this.deliveredCount += spans.length;
      } else {
        this.lastFailure = { error: result.error };
        // The rest of a partly rejected batch did arrive.
        if (result.error instanceof NotRecordedError) {
          this.deliveredCount += spans.length - result.error.lostCount;
        }
      }
      done(result);
    });
  }

  // Waits for the batches still on their way.
  async forceFlush(): Promise<void> {
    await this.#inner.forceFlush?.();
  }

  shutdown(): Promise<void> {
    return this.#inner.shutdown();
  }
}
