// One traced run: the Langfuse exporter and the wrapper that shows each model request.
//
// Everything Langfuse's libraries could otherwise take from the environment, and that
// decides where data goes or what is printed, is set here on purpose.
import { LogLevel, configureGlobalLogger } from '@langfuse/core';
import { LangfuseSpanProcessor } from '@langfuse/otel';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import type { SpanExporter } from '@opentelemetry/sdk-trace-node';
import type { LangfuseSettings } from './langfuse-setup.ts';
import type { ModelGateway } from './model-gateway.ts';
import { withTracing } from './tracing.ts';

// What the plan command needs to trace its run.
export interface RunTracing {
  // Printed when the run starts: where the traces go, and whether they carry content.
  startLine: string;
  traceGateway(gateway: ModelGateway): ModelGateway;
}

export interface LangfuseRun extends RunTracing {
  // Sends everything; see flushTracing.
  finish(): Promise<string | null>;
}

// How long one attempt to deliver traces may take (Langfuse's own default).
const SEND_TIMEOUT_SECONDS = 5;
// The longest the end of a run may wait for its traces.
export const FLUSH_LIMIT_MS = 10_000;

// Names the spans made for model requests.
const REQUEST_TRACER_NAME = 'briefrender-gateway';

export function startLangfuseRun(settings: LangfuseSettings, exporter?: SpanExporter): LangfuseRun {
  // At its debug level, which LANGFUSE_DEBUG can turn on, the library prints the public key
  // and every span to the terminal.
  configureGlobalLogger({ level: LogLevel.ERROR });

  const langfuseProcessor = new LangfuseSpanProcessor({
    baseUrl: settings.baseUrl,
    publicKey: settings.publicKey,
    secretKey: settings.secretKey,
    timeout: SEND_TIMEOUT_SECONDS,
    // Media found in a prompt would be uploaded to an address the server chooses, which
    // may be a host the owner did not name.
    mediaUploadEnabled: false,
    // The provider below belongs to this run alone, so every span it makes is ours.
    shouldExportSpan: () => true,
    exporter,
  });
  const provider = new NodeTracerProvider({ spanProcessors: [langfuseProcessor] });

  async function finish(): Promise<string | null> {
    const problem = await problemSending(provider.shutdown());
    return problem === null
      ? null
      : `The traces could not be sent to ${settings.baseUrl} (${problem}). The run itself is not affected.`;
  }

  return {
    startLine: `Tracing this run to ${settings.baseUrl} (prompt and reply text are not included).`,
    traceGateway: (gateway) => withTracing(gateway, provider.getTracer(REQUEST_TRACER_NAME)),
    finish,
  };
}

// Null when the spans were delivered, otherwise a few words on why not. Never rejects, and
// gives up at FLUSH_LIMIT_MS so a silent server cannot keep the command from ending.
async function problemSending(sending: Promise<void>): Promise<string | null> {
  let timer: NodeJS.Timeout | undefined;
  const outOfTime = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve('no answer in time'), FLUSH_LIMIT_MS);
  });
  const sent = sending.then(() => null, whyNotSent);
  const problem = await Promise.race([sent, outOfTime]);
  clearTimeout(timer);
  return problem;
}

// The exporter's error has the HTTP status as `code`. Its message is not shown: it can
// quote the server's answer.
function whyNotSent(error: unknown): string {
  const hasHttpStatus = error instanceof Error && 'code' in error && typeof error.code === 'number';
  return hasHttpStatus ? `HTTP ${error.code}` : 'the server could not be reached';
}
