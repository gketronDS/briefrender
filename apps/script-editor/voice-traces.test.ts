// Recordings of paid voice runs that end at the same moment, as they can in the web app.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recordPaidVoice } from '../cli/src/voice-recording.ts';
import { readTracingSettings } from '../orchestrator/gateway/langfuse-setup.ts';
import { MemoryTraceExporter } from '../orchestrator/gateway/testing/memory-trace-exporter.ts';
import { recordInTurn } from './voice-traces.ts';

const DECISION = readTracingSettings({ LANGFUSE_PUBLIC_KEY: 'public-not-real', LANGFUSE_SECRET_KEY: 'secret-not-real' }, { kind: 'on' });

function testTerminal() {
  let printed = '';
  const stream = { write: (text: string) => (printed += text) };
  return { stdout: stream, stderr: stream, printed: () => printed };
}

// Records a run with one request, in the trace of the plan run whose id has only this digit.
function recordRun(terminal: ReturnType<typeof testTerminal>, exporter: MemoryTraceExporter, digit: string): Promise<void> {
  const now = new Date();
  const planTrace = { traceId: digit.repeat(32), rootSpanId: 'b7ad6b7169203331', sessionId: '6f1c1f5e-0f0e-4f53-9d0c-0b7a1f6d2c11', environment: 'paid' as const, prompts: [] };
  const recording = { folder: 'not-used', tracing: { decision: DECISION, exporter }, draft: { planTrace, draftedAt: now, revision: 1, scenes: [] } };
  const request = { outcome: 'saved', characters: 10, reportedCharacterCost: null, sentAt: now, endedAt: now };
  const preview = { model: 'eleven_v3', usdPer1000Characters: 0.08, requests: 1 };
  const paidRun = { preview, outcome: 'ok', records: [request], startedAt: now, endedAt: now } as unknown as Parameters<typeof recordPaidVoice>[2];
  return recordInTurn(terminal, () => recordPaidVoice(terminal, recording, paidRun));
}

const tracesOf = (exporter: MemoryTraceExporter) => exporter.getFinishedSpans().map((span) => `${span.name} ${span.spanContext().traceId[0]}`).sort();

test('recordings that begin at the same moment each reach their own trace, once', async () => {
  const exporter = new MemoryTraceExporter();
  const terminal = testTerminal();
  await Promise.all(['1', '2', '3'].map((digit) => recordRun(terminal, exporter, digit)));
  assert.deepEqual(tracesOf(exporter), ['briefrender.voice 1', 'briefrender.voice 2', 'briefrender.voice 3', 'briefrender.voice_request 1', 'briefrender.voice_request 2', 'briefrender.voice_request 3']);
  assert.doesNotMatch(terminal.printed(), /could not be|not recorded/);
});

test('one that a server does not answer does not hold up the next, and one that fails does not stop it', async () => {
  // Never says that anything arrived.
  class SilentExporter extends MemoryTraceExporter {
    override export(): void {}
  }
  const terminal = testTerminal();
  const failed = recordInTurn(terminal, () => Promise.reject(new TypeError('made up')));
  const unanswered = recordRun(terminal, new SilentExporter(), '1');
  const exporter = new MemoryTraceExporter();
  let isAnswered = false;
  void unanswered.then(() => (isAnswered = true));
  await recordRun(terminal, exporter, '2');
  await failed;
  assert.equal(isAnswered, false);
  assert.deepEqual(tracesOf(exporter), ['briefrender.voice 2', 'briefrender.voice_request 2']);
  assert.match(terminal.printed(), /not recorded, because of an error in this program\.\n/);
  await unanswered;
  assert.match(terminal.printed(), /The cost of this voice run is missing from the trace: .*no answer in time/);
});
