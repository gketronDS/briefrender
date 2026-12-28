// Keeps a job from paying twice for one request, also when the worker that sent it has died.
// Every request is written down before it is sent, and its answer when it arrives; the rules are
// in packages/server/src/jobs/model-calls.ts. The reply cache does the same work for a folder on
// one computer, but it writes nothing down before sending.
import { randomUUID } from 'node:crypto';
import type { CallOutcome, CallRecord, OpenedCall } from '../../../packages/server/src/jobs/model-calls.ts';
import { GatewayError, failedBeforeSending, requestBody } from './model-gateway.ts';
import type { GatewayErrorCode, JsonRequest, ModelGateway, ModelReply, TextRequest, TokenUsage } from './model-gateway.ts';
import { PRICE_TABLE, costUsd } from './model-prices.ts';
import type { PriceTable } from './model-prices.ts';
import { replyCacheKey } from './reply-cache.ts';
import { ceilingCostUsd } from './token-estimate.ts';

export interface DurableGateway extends ModelGateway {
  // Resolves when no request is under way. A job must wait for this before it ends, so that no
  // answer that is still coming is lost.
  allSettled(): Promise<void>;
}

// What is kept of a reply, or of a failure that is a reply too.
interface KeptReply {
  value: unknown;
  usage: TokenUsage;
}
interface KeptFailure {
  code: GatewayErrorCode;
  message: string;
  usage: TokenUsage | null;
}

// `signal` stops new requests; one that was sent is always waited for.
export function withDurableCalls(inner: ModelGateway, record: CallRecord, signal: AbortSignal, table: PriceTable = PRICE_TABLE): DurableGateway {
  // Two equal requests at the same moment are one request. Without this the second would find
  // the first one's row, still without an answer, and take it for one that a dead worker left.
  const underWay = new Map<string, Promise<ModelReply<unknown>>>();

  function sendOnce(request: TextRequest, send: () => Promise<ModelReply<unknown>>): Promise<ModelReply<unknown>> {
    const body = requestBody(request);
    const requestSha256 = replyCacheKey(inner.name, body);
    const twin = underWay.get(requestSha256);
    if (twin !== undefined) {
      return twin;
    }
    // Also throws for a model without a price, before anything is written down.
    const ceilingUsd = ceilingCostUsd(body, table);
    const reply = openThenSend(request, requestSha256, ceilingUsd, send).finally(() => underWay.delete(requestSha256));
    underWay.set(requestSha256, reply);
    return reply;
  }

  async function openThenSend(request: TextRequest, requestSha256: string, ceilingUsd: number, send: () => Promise<ModelReply<unknown>>): Promise<ModelReply<unknown>> {
    refuseWhenStopped(request);
    const callId = randomUUID();
    let opened: OpenedCall;
    try {
      opened = await record.open({ callId, requestSha256, label: request.label, model: request.model, ceilingUsd });
    } catch (error) {
      await forgetUnsent(callId);
      throw error;
    }
    if (opened.kind === 'stopped') {
      await forgetUnsent(callId);
    }
    if (opened.kind !== 'send') {
      return keptReply(request, opened);
    }
    let reply: ModelReply<unknown>;
    try {
      refuseWhenStopped(request); // Opening it may have taken a while.
      reply = await send();
    } catch (error) {
      await record.settle(callId, outcomeOfFailure(request, error));
      throw error;
    }
    const { value, usage } = reply;
    await record.settle(callId, { kind: 'answered', costUsd: costUsd(request.model, usage, table), answer: { value, usage } satisfies KeptReply });
    return reply;
  }

  // open may have written the row although its reply was lost. Nothing was sent, so nobody should be
  // asked about it later. When this fails too, they are asked: too careful, but not wrong.
  async function forgetUnsent(callId: string): Promise<void> {
    await record.settle(callId, { kind: 'not_sent' }).catch(() => {});
  }

  function refuseWhenStopped(request: TextRequest): void {
    if (signal.aborted) {
      throw stopped(request);
    }
  }

  function outcomeOfFailure(request: TextRequest, error: unknown): CallOutcome {
    if (failedBeforeSending(error)) {
      return { kind: 'not_sent' };
    }
    // No answer, or something unforeseen: it may have been paid for.
    if (!(error instanceof GatewayError) || error.code === 'timeout' || error.code === 'network_error') {
      return { kind: 'unknown' };
    }
    const { code, message, usage } = error;
    return { kind: 'failed', costUsd: usage === null ? null : costUsd(request.model, usage, table), answer: { code, message, usage } satisfies KeptFailure };
  }

  return {
    name: inner.name,

    async sendText(request: TextRequest): Promise<ModelReply<string>> {
      const reply = await sendOnce(request, () => inner.sendText(request));
      if (typeof reply.value !== 'string') {
        throw unusable(request);
      }
      return { ...reply, value: reply.value };
    },

    async sendJson<T>(request: JsonRequest<T>): Promise<ModelReply<T>> {
      const reply = await sendOnce(request, () => inner.sendJson(request));
      const checked = request.schema.safeParse(reply.value);
      if (!checked.success) {
        throw unusable(request);
      }
      return { ...reply, value: checked.data };
    },

    async allSettled(): Promise<void> {
      await Promise.allSettled(underWay.values());
    },
  };
}

// The answer to a request that is not to be sent (again).
function keptReply(request: TextRequest, opened: Exclude<OpenedCall, { kind: 'send' }>): ModelReply<unknown> {
  const requestLabel = request.label;
  switch (opened.kind) {
    case 'answered': {
      const { value, usage } = opened.answer as KeptReply;
      return { value, usage, fromCache: true };
    }
    case 'failed': {
      // No usage: it was counted when it happened, and nothing was sent now.
      const { code, message } = opened.answer as KeptFailure;
      throw new GatewayError(code, message, { requestLabel });
    }
    case 'uncertain':
      throw new GatewayError('answer_missing', `Request "${requestLabel}" was sent before and its answer never arrived, so it was not sent again.`, { requestLabel });
    case 'over_budget':
      throw new GatewayError(
        'over_approved_budget',
        `Sending "${requestLabel}" could go past the approved ${opened.maxRequests} requests or $${opened.maxCostUsd.toFixed(4)}. Nothing was sent.`,
        { requestLabel },
      );
    case 'stopped':
      throw stopped(request);
  }
}

function stopped(request: TextRequest): GatewayError {
  return new GatewayError('stopped', `The work was stopped, so request "${request.label}" was not sent.`, { requestLabel: request.label });
}

function unusable(request: TextRequest): GatewayError {
  return new GatewayError('cache_corrupt', `The kept reply to request "${request.label}" does not have the expected shape.`, { requestLabel: request.label });
}
