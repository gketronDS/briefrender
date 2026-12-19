// A record of every model call a run makes, and the cost table printed from it.

import type { JsonRequest, ModelGateway, ModelReply, PlanStage, TextRequest, TokenUsage } from './model-gateway.ts';
import { PRICE_TABLE, costUsd, type PriceTable } from './model-prices.ts';

export interface ModelCallRecord {
  stage: PlanStage;
  label: string;
  model: string;
  fromCache: boolean;
  usage: TokenUsage;
  costUsd: number;
}

export interface UsageLedger {
  readonly records: ModelCallRecord[];
}

export function createUsageLedger(): UsageLedger {
  return { records: [] };
}

// Writes one record per answered request. A request that fails is not
// recorded here: nothing is known about what it cost.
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
      usage: reply.usage,
      costUsd: cost,
    });
  }

  return {
    name: inner.name,

    async sendText(request: TextRequest): Promise<ModelReply<string>> {
      const reply = await inner.sendText(request);
      recordReply(request, reply);
      return reply;
    },

    async sendJson<T>(request: JsonRequest<T>): Promise<ModelReply<T>> {
      const reply = await inner.sendJson(request);
      recordReply(request, reply);
      return reply;
    },
  };
}

export interface StageCostRow {
  stage: PlanStage;
  model: string;
  requestsSent: number;
  repliesFromCache: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
}

const STAGES_IN_PIPELINE_ORDER: PlanStage[] = ['annotate', 'outline', 'narration'];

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
const COLUMN_WIDTHS = [9, 18, 4, 6, 9, 10];
const COLUMN_GAP = '  ';

function tableLine(cells: string[]): string {
  const paddedCells = cells.map((cell, index) => {
    const width = COLUMN_WIDTHS[index];
    return width === undefined ? cell : cell.padEnd(width);
  });
  return paddedCells.join(COLUMN_GAP);
}

function dollars(amount: number): string {
  return `$${amount.toFixed(4)}`;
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
  return [tableLine(COLUMN_TITLES), ...rowLines, totalLine, `Prices: ${table.source}.`];
}
