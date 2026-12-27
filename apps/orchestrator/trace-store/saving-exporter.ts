// Saves each batch of spans as one file instead of sending it to a server, for a run on a
// machine that cannot reach Langfuse. The file is the very text that would have been sent, so
// the start and end times in it are those of the run, however late it is loaded.
import { JsonTraceSerializer } from '@opentelemetry/otlp-transformer';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace-node';
import { MAX_TRACE_FILE_BYTES, TraceStoreError, newTraceFileName } from './trace-store.ts';
import type { TraceStore } from './trace-store.ts';

type ExportDone = Parameters<SpanExporter['export']>[1];

async function saveBatch(store: TraceStore, spans: ReadableSpan[]): Promise<void> {
  const bytes = JsonTraceSerializer.serializeRequest(spans);
  if (bytes === undefined) {
    throw new TraceStoreError('unavailable', 'Some records could not be written as JSON.');
  }
  if (bytes.byteLength > MAX_TRACE_FILE_BYTES) {
    throw new TraceStoreError('unavailable', 'Some records together are larger than the collector reads.');
  }
  await store.put(newTraceFileName(new Date()), bytes);
}

export function createSavingExporter(store: TraceStore): SpanExporter {
  const unfinishedSaves = new Set<Promise<void>>();

  async function forceFlush(): Promise<void> {
    await Promise.all(unfinishedSaves);
  }

  return {
    // A batch that could not be saved is reported to the caller, which counts it as lost.
    export(spans: ReadableSpan[], done: ExportDone): void {
      // 0 is OpenTelemetry's ExportResultCode.SUCCESS, 1 is FAILED.
      const save = saveBatch(store, spans).then(
        () => done({ code: 0 }),
        (error: Error) => done({ code: 1, error }),
      );
      unfinishedSaves.add(save);
      void save.finally(() => unfinishedSaves.delete(save));
    },
    forceFlush,
    shutdown: forceFlush,
  };
}
