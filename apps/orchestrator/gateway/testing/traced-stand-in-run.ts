// A traced stand-in run in a process of its own, started by langfuse-run.test.ts. The
// libraries read some settings from the real environment, and a bad one can make them loop
// without ever giving control back, which would hang the test runner itself. Spans are kept
// in memory. Prints one line of JSON: what flushTracing returned, and the spans delivered.
import { runDirector } from '../../director/director-graph.ts';
import { createFreeStandInGateway } from '../../director/free-stand-in.ts';
import { defaultPlanSettings } from '../../director/plan-settings.ts';
import { readInputDeck } from '../../director/testing/reference-runs.ts';
import { flushTracing, readTracingSettings, startTracing } from '../langfuse-setup.ts';
import { MemoryTraceExporter } from './memory-trace-exporter.ts';

// Answers a little later, as a real server does, so a too short time limit shows.
const DELIVERY_DELAY_MS = 50;

class SlowTraceExporter extends MemoryTraceExporter {
  override export(...[spans, done]: Parameters<MemoryTraceExporter['export']>): void {
    setTimeout(() => super.export(spans, done), DELIVERY_DELAY_MS);
  }
}

const deck = await readInputDeck('charts');
const exporter = new SlowTraceExporter();
const tracing = await startTracing(readTracingSettings(process.env, { kind: 'on' }), exporter);
if (tracing === null) {
  throw new Error('this script must be started with tracing on');
}
const gateway = tracing.traceGateway(createFreeStandInGateway());
await runDirector(deck, gateway, defaultPlanSettings(deck), undefined, tracing.callbacks);
const problem = await flushTracing();

const spans = exporter.getFinishedSpans().map((span) => ({ name: span.name, attributes: span.attributes }));
process.stdout.write(`${JSON.stringify({ problem, spans })}\n`);
