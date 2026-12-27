// How spans leave for the Langfuse server, and how many of them arrived.
//
// Langfuse's library would make this exporter itself, but then nobody can see a batch fail
// while the run goes on: only the last delivery reports its result. So the exporter is made
// here and wrapped in one that counts.
import { LANGFUSE_SDK_VERSION } from '@langfuse/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace-node';
import type { LangfuseSettings } from './langfuse-setup.ts';

// How long one attempt to deliver traces may take (Langfuse's own default).
const SEND_TIMEOUT_MS = 5_000;

type ExportDone = Parameters<SpanExporter['export']>[1];

// The same address and headers as Langfuse's own exporter (@langfuse/otel 6.2.0); compare
// them when that package is updated.
export function createLangfuseExporter(settings: LangfuseSettings): SpanExporter {
  const keyPair = Buffer.from(`${settings.publicKey}:${settings.secretKey}`).toString('base64');
  return new OTLPTraceExporter({
    url: `${settings.baseUrl}/api/public/otel/v1/traces`,
    headers: {
      Authorization: `Basic ${keyPair}`,
      'x-langfuse-sdk-name': 'javascript',
      'x-langfuse-sdk-version': LANGFUSE_SDK_VERSION,
      'x-langfuse-public-key': settings.publicKey,
      'x-langfuse-ingestion-version': '4',
    },
    timeoutMillis: SEND_TIMEOUT_MS,
  });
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
      // 0 is OpenTelemetry's ExportResultCode.SUCCESS.
      if (result.code === 0) {
        this.deliveredCount += spans.length;
      } else {
        this.lastFailure = { error: result.error };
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
