// Holds a run to the count and cost its owner approved. The check happens
// before a request is handed to the inner gateway, so a refused request
// never leaves the machine.

import {
  GatewayError,
  requestBody,
  type JsonRequest,
  type ModelGateway,
  type ModelReply,
  type TextRequest,
} from './model-gateway.ts';
import { PRICE_TABLE, costUsd, type PriceTable } from './model-prices.ts';
import { MAX_REQUEST_INPUT_TOKENS, ceilingCostUsd, estimateInputTokens } from './token-estimate.ts';

export interface ApprovedBudget {
  maxRequests: number;
  maxCostUsd: number;
}

export function withBudgetGuard(
  inner: ModelGateway,
  budget: ApprovedBudget,
  table: PriceTable = PRICE_TABLE,
): ModelGateway {
  let requestsSent = 0;
  // Dollars paid for replies that have arrived.
  let spentUsd = 0;
  // The ceiling of each request still waiting for its reply. Narration calls
  // can run at the same time, so without this a second request would not see
  // the first one's cost and both could pass a budget that fits only one.
  let reservedUsd = 0;

  // Throws if the request must not go out; otherwise reserves its place in the
  // budget. Returns the reserved ceiling so the caller can release it.
  function reserveBudgetFor(request: TextRequest): number {
    const body = requestBody(request);

    const estimatedInputTokens = estimateInputTokens(body);
    if (estimatedInputTokens > MAX_REQUEST_INPUT_TOKENS) {
      throw new GatewayError(
        'too_large',
        `The request "${request.label}" is about ${estimatedInputTokens} tokens, over the limit of ${MAX_REQUEST_INPUT_TOKENS}. Split the deck into smaller decks and run each one.`,
        { requestLabel: request.label },
      );
    }

    // Also throws unknown_model for a model with no price.
    const ceilingUsd = ceilingCostUsd(body, table);

    if (requestsSent + 1 > budget.maxRequests) {
      throw new GatewayError(
        'over_approved_budget',
        `Sending "${request.label}" would be request ${requestsSent + 1}, but only ${budget.maxRequests} were approved. Nothing was sent.`,
        { requestLabel: request.label },
      );
    }
    if (spentUsd + reservedUsd + ceilingUsd > budget.maxCostUsd) {
      throw new GatewayError(
        'over_approved_budget',
        `Sending "${request.label}" could bring the cost to $${(spentUsd + reservedUsd + ceilingUsd).toFixed(4)}, past the approved $${budget.maxCostUsd.toFixed(4)}. Nothing was sent.`,
        { requestLabel: request.label },
      );
    }

    requestsSent += 1;
    reservedUsd += ceilingUsd;
    return ceilingUsd;
  }

  // Runs one request: check and reserve, send, then swap the reservation for
  // the actual cost. A failed send still counts as sent, since the provider
  // may have started work, but its reservation is released.
  async function guarded<Reply>(
    request: TextRequest,
    send: () => Promise<ModelReply<Reply>>,
  ): Promise<ModelReply<Reply>> {
    const reservedForThisRequest = reserveBudgetFor(request);
    try {
      const reply = await send();
      spentUsd += costUsd(request.model, reply.usage, table);
      return reply;
    } finally {
      reservedUsd -= reservedForThisRequest;
    }
  }

  return {
    name: inner.name,

    sendText(request: TextRequest): Promise<ModelReply<string>> {
      return guarded(request, () => inner.sendText(request));
    },

    sendJson<T>(request: JsonRequest<T>): Promise<ModelReply<T>> {
      return guarded(request, () => inner.sendJson(request));
    },
  };
}
