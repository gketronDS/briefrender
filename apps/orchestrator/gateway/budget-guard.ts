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
  type TokenUsage,
} from './model-gateway.ts';
import { PRICE_TABLE, costUsd, type PriceTable } from './model-prices.ts';
import { MAX_REQUEST_INPUT_TOKENS, ceilingCostUsd, maxInputTokens } from './token-estimate.ts';

export interface ApprovedBudget {
  maxRequests: number;
  maxCostUsd: number;
}

function isUsableCost(amount: number): boolean {
  return Number.isFinite(amount) && amount >= 0;
}

// Every limit below is checked as "x > limit", and any comparison with NaN is
// false, so a limit that is not a real number would let everything through.
function assertUsableBudget(budget: ApprovedBudget): void {
  if (!Number.isInteger(budget.maxRequests) || budget.maxRequests < 0) {
    throw new Error(`The approved number of requests must be a whole number of 0 or more, not ${budget.maxRequests}.`);
  }
  if (!isUsableCost(budget.maxCostUsd)) {
    throw new Error(`The approved cost must be a finite number of dollars, 0 or more, not ${budget.maxCostUsd}.`);
  }
}

// What the guard has counted against the approval so far. It only reports: nothing
// here can raise or reset a limit.
export interface BudgetGuardCount {
  // Requests handed to the inner gateway, including failed ones and ones still waiting.
  requestsSent: number;
  // Requests still waiting for their reply.
  requestsInFlight: number;
  // Known costs, plus the whole ceiling of every request whose cost is not known: one
  // that failed without a usage report, or one still in flight. Never below what the
  // provider can bill for the requests sent so far.
  countedCostUsd: number;
}

export interface BudgetGuardedGateway extends ModelGateway {
  readCount(): BudgetGuardCount;
  // Refuses every later send, before sending, with `reason` as the error's message.
  // Requests already in flight are not cancelled; their replies still settle.
  stop(reason: string): void;
}

export function withBudgetGuard(
  inner: ModelGateway,
  budget: ApprovedBudget,
  table: PriceTable = PRICE_TABLE,
): BudgetGuardedGateway {
  assertUsableBudget(budget);

  let requestsSent = 0;
  let requestsInFlight = 0;
  // Dollars for requests that have finished, whether they succeeded or failed.
  let spentUsd = 0;
  // The ceiling of each request still waiting for its reply. Narration calls
  // can run at the same time, so without this a second request would not see
  // the first one's cost and both could pass a budget that fits only one.
  let reservedUsd = 0;
  // Set when a reply cost more than its ceiling, or by stop(); every later send is refused.
  let stoppedBecause: string | null = null;

  // Throws if the request must not go out; otherwise reserves its place in the
  // budget. Returns the reserved ceiling so the caller can settle it.
  function reserveBudgetFor(request: TextRequest): number {
    if (stoppedBecause !== null) {
      throw new GatewayError('over_approved_budget', stoppedBecause, { requestLabel: request.label });
    }
    const body = requestBody(request);

    const largestPossibleInputTokens = maxInputTokens(body);
    if (largestPossibleInputTokens > MAX_REQUEST_INPUT_TOKENS) {
      throw new GatewayError(
        'too_large',
        `The request "${request.label}" could be up to ${largestPossibleInputTokens} tokens, over the limit of ${MAX_REQUEST_INPUT_TOKENS}. Split the deck into smaller decks and run each one.`,
        { requestLabel: request.label },
      );
    }

    // Also throws unknown_model for a model with no price.
    const ceilingUsd = ceilingCostUsd(body, table);
    // A backstop: comparisons with NaN are false, so an unusable ceiling would
    // pass every check below. Nothing is reserved and nothing is counted.
    if (!isUsableCost(ceilingUsd)) {
      throw new GatewayError(
        'invalid_request',
        `The largest possible cost of request "${request.label}" could not be worked out, so it was not sent.`,
        { requestLabel: request.label },
      );
    }

    if (requestsSent + 1 > budget.maxRequests) {
      throw new GatewayError(
        'over_approved_budget',
        `Sending "${request.label}" would be request ${requestsSent + 1}, but only ${budget.maxRequests} were approved. Nothing was sent.`,
        { requestLabel: request.label },
      );
    }
    const possibleTotalUsd = spentUsd + reservedUsd + ceilingUsd;
    if (possibleTotalUsd > budget.maxCostUsd) {
      throw new GatewayError(
        'over_approved_budget',
        `Sending "${request.label}" could bring the cost to $${possibleTotalUsd.toFixed(4)}, past the approved $${budget.maxCostUsd.toFixed(4)}. Nothing was sent.`,
        { requestLabel: request.label },
      );
    }

    requestsSent += 1;
    requestsInFlight += 1;
    reservedUsd += ceilingUsd;
    return ceilingUsd;
  }

  // Turns the reservation into money spent. `usage` is what the request
  // really used; without it the request may still have been billed, so the
  // whole ceiling is counted as spent. Stops the run if the real cost passed
  // the ceiling, since the estimate behind the ceiling was then wrong.
  function settle(request: TextRequest, reservedCeilingUsd: number, usage: TokenUsage | null): number {
    const actualUsd = usage === null ? Number.NaN : costUsd(request.model, usage, table);
    const costIsKnown = isUsableCost(actualUsd);

    spentUsd += costIsKnown ? actualUsd : reservedCeilingUsd;
    reservedUsd -= reservedCeilingUsd;
    requestsInFlight -= 1;

    if (costIsKnown && actualUsd > reservedCeilingUsd && stoppedBecause === null) {
      stoppedBecause =
        `A reply for ${request.label} cost more than its estimated maximum ` +
        `($${actualUsd.toFixed(4)} against $${reservedCeilingUsd.toFixed(4)}), ` +
        'so the run was stopped before sending anything else.';
    }
    return actualUsd;
  }

  // Runs one request: check and reserve, send, then settle. A failed send
  // still counts as sent and as spent: the provider may have billed it.
  async function guarded<Reply>(
    request: TextRequest,
    send: () => Promise<ModelReply<Reply>>,
  ): Promise<ModelReply<Reply>> {
    const reservedCeilingUsd = reserveBudgetFor(request);

    let reply: ModelReply<Reply>;
    try {
      reply = await send();
    } catch (error) {
      const billedUsage = error instanceof GatewayError ? error.usage : null;
      settle(request, reservedCeilingUsd, billedUsage);
      throw error;
    }

    const actualUsd = settle(request, reservedCeilingUsd, reply.usage);
    if (!isUsableCost(actualUsd)) {
      // settle() has already counted the whole ceiling as spent.
      throw new GatewayError(
        'invalid_reply',
        `The reply to request "${request.label}" reported token counts that are not usable numbers, so its cost is unknown.`,
        { requestLabel: request.label },
      );
    }
    return reply;
  }

  return {
    name: inner.name,

    sendText(request: TextRequest): Promise<ModelReply<string>> {
      return guarded(request, () => inner.sendText(request));
    },

    sendJson<T>(request: JsonRequest<T>): Promise<ModelReply<T>> {
      return guarded(request, () => inner.sendJson(request));
    },

    readCount(): BudgetGuardCount {
      return { requestsSent, requestsInFlight, countedCostUsd: spentUsd + reservedUsd };
    },

    // The first reason is kept: if the tripwire has already stopped the run, that is
    // the more useful message.
    stop(reason: string): void {
      if (stoppedBecause === null) {
        stoppedBecause = reason;
      }
    },
  };
}
