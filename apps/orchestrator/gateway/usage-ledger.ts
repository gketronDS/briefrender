// A record of every model call a run makes, and the cost table printed from it.

import {
  GatewayError,
  ZERO_USAGE,
  failedBeforeSending,
  type JsonRequest,
  type ModelGateway,
  type ModelReply,
  type ModelStage,
  type TextRequest,
  type TokenUsage,
} from './model-gateway.ts';
import { PRICE_TABLE, costUsd, type PriceTable } from './model-prices.ts';

export interface ModelCallRecord {
  stage: ModelStage;
  label: string;
  model: string;
  fromCache: boolean;
  // A failed call may still have been billed.
  outcome: 'ok' | 'failed';
  // False for a failed call that reported no usage: its real cost is unknown and recorded as 0.
  usageKnown: boolean;
  usage: TokenUsage;
  costUsd: number;
}

export interface UsageLedger {
  readonly records: ModelCallRecord[];
}

export function createUsageLedger(): UsageLedger {
  return { records: [] };
}

// Writes one record per request that was sent, answered or failed. A request
// refused before it left the machine (see `failedBeforeSending`) cost nothing
// and leaves no record. A failed request that
// carries usage (a reply arrived but could not be used) is recorded with it.
// One that carries none is recorded with zero usage and `usageKnown: false`.
// Errors are rethrown unchanged.
export function withUsageLedger(
  inner: ModelGateway,
  ledger: UsageLedger,
  table: PriceTable = PRICE_TABLE,
): ModelGateway {
  function recordReply(request: TextRequest, reply: ModelReply<unknown>): void {
    // A reply read back from disk spent nothing today, whatever it cost when first fetched.
    const cost = reply.fromCache ? 0 : costUsd(request.model, reply.usage, table);
    ledger.records.push({
      stage: request.stage,
      label: request.label,
      model: request.model,
      fromCache: reply.fromCache,
      outcome: 'ok',
      usageKnown: true,
      usage: reply.usage,
      costUsd: cost,
    });
  }

  function recordFailure(request: TextRequest, error: unknown): void {
    if (failedBeforeSending(error)) return;
    const billedUsage = error instanceof GatewayError ? error.usage : null;
    const billedCost = billedUsage === null ? Number.NaN : costUsd(request.model, billedUsage, table);
    // Usage whose cost is not a finite number of 0 or more cannot be trusted: record it as unknown.
    const costIsKnown = billedUsage !== null && Number.isFinite(billedCost) && billedCost >= 0;
    ledger.records.push({
      stage: request.stage,
      label: request.label,
      model: request.model,
      fromCache: false,
      outcome: 'failed',
      usageKnown: costIsKnown,
      usage: costIsKnown ? billedUsage : ZERO_USAGE,
      costUsd: costIsKnown ? billedCost : 0,
    });
  }

  return {
    name: inner.name,

    async sendText(request: TextRequest): Promise<ModelReply<string>> {
      let reply: ModelReply<string>;
      try {
        reply = await inner.sendText(request);
      } catch (error) {
        recordFailure(request, error);
        throw error;
      }
      recordReply(request, reply);
      return reply;
    },

    async sendJson<T>(request: JsonRequest<T>): Promise<ModelReply<T>> {
      let reply: ModelReply<T>;
      try {
        reply = await inner.sendJson(request);
      } catch (error) {
        recordFailure(request, error);
        throw error;
      }
      recordReply(request, reply);
      return reply;
    },
  };
}

export interface StageCostRow {
  stage: ModelStage;
  model: string;
  // Includes failed requests that may have reached the provider; requests refused before sending are not recorded.
  requestsSent: number;
  failedRequests: number;
  // Failed requests that reported no usage, so their cost is missing from `costUsd`.
  failedRequestsOfUnknownCost: number;
  repliesFromCache: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
}

const STAGES_IN_PIPELINE_ORDER: ModelStage[] = ['story.select', 'story.propose', 'story.check', 'annotate', 'outline', 'narration'];

// One row per stage that made at least one call. Token counts add up only the
// requests that were sent: a reply from the cache used no tokens this run.
export function stageCostRows(records: ModelCallRecord[]): StageCostRow[] {
  const rows: StageCostRow[] = [];
  for (const stage of STAGES_IN_PIPELINE_ORDER) {
    const stageRecords = records.filter((record) => record.stage === stage);
    const firstRecord = stageRecords[0];
    if (firstRecord === undefined) continue;

    const sentRecords = stageRecords.filter((record) => !record.fromCache);
    rows.push({
      stage,
      model: firstRecord.model, // one model per stage in a run
      requestsSent: sentRecords.length,
      failedRequests: stageRecords.filter((record) => record.outcome === 'failed').length,
      failedRequestsOfUnknownCost: stageRecords.filter(
        (record) => record.outcome === 'failed' && !record.usageKnown,
      ).length,
      repliesFromCache: stageRecords.length - sentRecords.length,
      inputTokens: sum(sentRecords.map((record) => record.usage.inputTokens)),
      outputTokens: sum(sentRecords.map((record) => record.usage.outputTokens)),
      cacheReadTokens: sum(sentRecords.map((record) => record.usage.cacheReadTokens)),
      costUsd: sum(stageRecords.map((record) => record.costUsd)),
    });
  }
  return rows;
}

function sum(numbers: number[]): number {
  return numbers.reduce((total, value) => total + value, 0);
}

// Column widths, taken from the header text. Cells are padded on the right
// and the last column (Cost) is not padded, so no line ends in spaces.
const COLUMN_TITLES = ['Stage', 'Model', 'Sent', 'Cached', 'Input tok', 'Output tok', 'Cost'];
// The planner's stages fit in 9 characters; a story stage is longer and pushes its line along.
const COLUMN_WIDTHS = [9, 18, 4, 6, 9, 10];
const COLUMN_GAP = '  ';

function tableLine(cells: string[]): string {
  const paddedCells = cells.map((cell, index) => {
    const width = COLUMN_WIDTHS[index];
    return width === undefined ? cell : cell.padEnd(width);
  });
  return paddedCells.join(COLUMN_GAP);
}

export function dollars(amount: number): string {
  return `$${amount.toFixed(4)}`;
}

// For a figure that must not be shown as less than it is: rounded up (never down) to 4
// decimals, the same way the preview rounds its "At most" figure. Multiplying by 10,000 can
// land a hair below a whole number in floating point, so the result is checked and stepped
// up once if it came out low.
export function dollarsRoundedUp(amount: number): string {
  let rounded = Number((Math.ceil(amount * 10_000) / 10_000).toFixed(4));
  if (rounded < amount) {
    rounded = Number((rounded + 0.0001).toFixed(4));
  }
  return `$${rounded.toFixed(4)}`;
}

export function formatCostTable(rows: StageCostRow[], table: PriceTable): string[] {
  const rowLines = rows.map((row) =>
    tableLine([
      row.stage,
      row.model,
      String(row.requestsSent),
      String(row.repliesFromCache),
      String(row.inputTokens),
      String(row.outputTokens),
      dollars(row.costUsd),
    ]),
  );
  const totalLine = tableLine([
    'Total',
    '',
    String(sum(rows.map((row) => row.requestsSent))),
    String(sum(rows.map((row) => row.repliesFromCache))),
    String(sum(rows.map((row) => row.inputTokens))),
    String(sum(rows.map((row) => row.outputTokens))),
    dollars(sum(rows.map((row) => row.costUsd))),
  ]);
  const unknownCostCount = sum(rows.map((row) => row.failedRequestsOfUnknownCost));
  const warningLines = unknownCostCount === 0 ? [] : [unknownCostWarning(unknownCostCount)];
  return [tableLine(COLUMN_TITLES), ...rowLines, totalLine, ...warningLines, `Prices: ${table.source}.`];
}

function unknownCostWarning(count: number): string {
  if (count === 1) return '1 failed request may have been billed; its cost is not included.';
  return `${count} failed requests may have been billed; their cost is not included.`;
}
