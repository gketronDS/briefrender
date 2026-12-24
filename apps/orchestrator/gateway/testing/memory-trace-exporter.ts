// Keeps finished spans in memory instead of sending them anywhere. OpenTelemetry's own
// in-memory exporter forgets its spans when it is shut down, which is what flushTracing
// does, so this one keeps them for the test to read.
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace-node';

export class MemoryTraceExporter extends InMemorySpanExporter {
  isShutDown = false;

  override async shutdown(): Promise<void> {
    this.isShutDown = true;
  }
}
