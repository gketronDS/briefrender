// Opens one OpenTelemetry span per model request. It uses only the OpenTelemetry API, so
// it neither knows nor decides where spans go; langfuse-run.ts does.
//
// Where it sits in the chain of gateways: outermost, around the ledger, the reply cache,
// the budget guard and the client. The cache answers a repeated request without calling
// anything inside it, so a wrapper placed further in would never see cached replies, nor
// requests the guard refused before sending. Outermost also means exactly one span per
// request a stage makes, whatever happens inside.
import { SpanStatusCode, context } from '@opentelemetry/api';
import type { Context, Span, Tracer } from '@opentelemetry/api';
import {
  GatewayError,
  type JsonRequest,
  type ModelGateway,
  type ModelReply,
  type TextRequest,
  type TokenUsage,
} from './model-gateway.ts';
import { costUsd } from './model-prices.ts';

// The attribute names. The `gen_ai.` ones are OpenTelemetry's names for model requests.
export const SPAN_ATTRIBUTE = {
  gateway: 'briefrender.gateway',
  stage: 'briefrender.stage',
  label: 'briefrender.label',
  promptId: 'briefrender.prompt_id',
  promptVersion: 'briefrender.prompt_version',
  model: 'gen_ai.request.model',
  maxTokens: 'gen_ai.request.max_tokens',
  inputTokens: 'gen_ai.usage.input_tokens',
  outputTokens: 'gen_ai.usage.output_tokens',
  costUsd: 'briefrender.cost_usd',
  fromCache: 'briefrender.from_cache',
  outcome: 'briefrender.outcome',
  errorCode: 'briefrender.error_code',
  prompt: 'briefrender.prompt',
  reply: 'briefrender.reply',
} as const;

export interface TracingOptions {
  // Attach the prompt and the reply text. Off unless asked for: they carry the deck's text.
  includeContent?: boolean;
  // Asked at each request for the span it belongs under (the planning step now running).
  // Without it, the request goes under OpenTelemetry's active span, if there is one.
  parentContext?: () => Context;
}

export function withTracing(inner: ModelGateway, tracer: Tracer, options: TracingOptions = {}): ModelGateway {
  const includeContent = options.includeContent === true;
  const parentContext = options.parentContext ?? (() => context.active());

  function startSpan(request: TextRequest): Span {
    const attributes = {
      [SPAN_ATTRIBUTE.gateway]: inner.name,
      [SPAN_ATTRIBUTE.stage]: request.stage,
      [SPAN_ATTRIBUTE.label]: request.label,
      [SPAN_ATTRIBUTE.model]: request.model,
      [SPAN_ATTRIBUTE.maxTokens]: request.maxTokens,
    };
    const span = tracer.startSpan(`briefrender.${request.stage}`, { attributes }, parentContext());
    if (request.promptTemplate !== undefined) {
      span.setAttribute(SPAN_ATTRIBUTE.promptId, request.promptTemplate.id);
      span.setAttribute(SPAN_ATTRIBUTE.promptVersion, request.promptTemplate.version);
    }
    if (includeContent) {
      span.setAttribute(SPAN_ATTRIBUTE.prompt, request.prompt);
    }
    return span;
  }

  // Runs one request inside its span. The reply or the error passes through unchanged.
  async function traced<Reply>(
    request: TextRequest,
    send: () => Promise<ModelReply<Reply>>,
  ): Promise<ModelReply<Reply>> {
    const span = startSpan(request);
    try {
      const reply = await send();
      recordReply(span, request, reply);
      if (includeContent) {
        span.setAttribute(SPAN_ATTRIBUTE.reply, replyText(reply.value));
      }
      return reply;
    } catch (error) {
      recordFailure(span, request, error);
      throw error;
    } finally {
      span.end();
    }
  }

  return {
    name: inner.name,

    sendText(request: TextRequest): Promise<ModelReply<string>> {
      return traced(request, () => inner.sendText(request));
    },

    sendJson<T>(request: JsonRequest<T>): Promise<ModelReply<T>> {
      return traced(request, () => inner.sendJson(request));
    },
  };
}

function recordReply(span: Span, request: TextRequest, reply: ModelReply<unknown>): void {
  recordTokens(span, reply.usage);
  // As in the ledger: a reply read back from disk spent nothing today. Its token counts
  // are those of the request that first fetched it.
  recordCost(span, reply.fromCache ? 0 : knownCostUsd(request.model, reply.usage));
  span.setAttribute(SPAN_ATTRIBUTE.fromCache, reply.fromCache);
  span.setAttribute(SPAN_ATTRIBUTE.outcome, 'ok');
}

// Only the error's code is recorded. A message or a cause may quote what was sent.
function recordFailure(span: Span, request: TextRequest, error: unknown): void {
  const errorCode = error instanceof GatewayError ? error.code : 'unexpected_error';
  const billedUsage = error instanceof GatewayError ? error.usage : null;
  if (billedUsage !== null) {
    recordTokens(span, billedUsage);
    recordCost(span, knownCostUsd(request.model, billedUsage));
  }
  span.setAttribute(SPAN_ATTRIBUTE.outcome, 'failed');
  span.setAttribute(SPAN_ATTRIBUTE.errorCode, errorCode);
  span.setStatus({ code: SpanStatusCode.ERROR, message: errorCode });
}

function recordTokens(span: Span, usage: TokenUsage): void {
  span.setAttribute(SPAN_ATTRIBUTE.inputTokens, usage.inputTokens);
  span.setAttribute(SPAN_ATTRIBUTE.outputTokens, usage.outputTokens);
}

// An unknown cost is left out rather than shown as 0.
function recordCost(span: Span, cost: number | null): void {
  if (cost !== null) {
    span.setAttribute(SPAN_ATTRIBUTE.costUsd, cost);
  }
}

// The cost, or null when it cannot be worked out. costUsd throws for a model with no
// price; tracing must never be the reason a request fails, so that is caught here.
function knownCostUsd(model: string, usage: TokenUsage): number | null {
  try {
    const cost = costUsd(model, usage);
    return Number.isFinite(cost) && cost >= 0 ? cost : null;
  } catch {
    return null;
  }
}

function replyText(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}
