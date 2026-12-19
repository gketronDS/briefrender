// The files the `plan` command writes into the deck's folder: plan.json and
// plan-cost.json, and the check that the folder can hold them before a paid run.
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ModelGateway } from '../../orchestrator/gateway/model-gateway.ts';
import { PRICE_TABLE } from '../../orchestrator/gateway/model-prices.ts';
import { stageCostRows } from '../../orchestrator/gateway/usage-ledger.ts';
import type { ModelCallRecord, StageCostRow } from '../../orchestrator/gateway/usage-ledger.ts';

export const REPLY_CACHE_FOLDER = 'model-replies';

// What the owner approved for a real run; null for the free stand-in.
export interface ApprovedRun {
  digest: string;
  maxRequests: number;
  maxCostUsd: number;
}

export function planJsonPath(folder: string): string {
  return join(folder, 'plan.json');
}

export function planCostJsonPath(folder: string): string {
  return join(folder, 'plan-cost.json');
}

// plan-cost.json describes the latest run only, and each rerun replaces it. Every paid run
// also adds its cost record to this file, one JSON line per run, so what an earlier run
// spent (a failed one, say) stays on record after a rerun.
export function planCostHistoryPath(folder: string): string {
  return join(folder, 'plan-cost-history.jsonl');
}

// The sum of every call's cost, added in call order. plan-cost.json's total is this same
// sum, so it equals the sum of its calls exactly.
export function totalCostUsd(records: ModelCallRecord[]): number {
  return records.reduce((sum, record) => sum + record.costUsd, 0);
}

// plan-cost.json uses snake_case keys throughout, like plan.json and deck.json.
function stageRowJson(row: StageCostRow) {
  return {
    stage: row.stage,
    model: row.model,
    requests_sent: row.requestsSent,
    failed_requests: row.failedRequests,
    failed_requests_of_unknown_cost: row.failedRequestsOfUnknownCost,
    replies_from_cache: row.repliesFromCache,
    input_tokens: row.inputTokens,
    output_tokens: row.outputTokens,
    cache_read_tokens: row.cacheReadTokens,
    cost_usd: row.costUsd,
  };
}

function callRecordJson(record: ModelCallRecord) {
  return {
    stage: record.stage,
    label: record.label,
    model: record.model,
    from_cache: record.fromCache,
    outcome: record.outcome,
    usage_known: record.usageKnown,
    usage: {
      input_tokens: record.usage.inputTokens,
      output_tokens: record.usage.outputTokens,
      cache_read_tokens: record.usage.cacheReadTokens,
      cache_write_tokens: record.usage.cacheWriteTokens,
    },
    cost_usd: record.costUsd,
  };
}

export function costFileJson(gatewayName: ModelGateway['name'], approved: ApprovedRun | null, records: ModelCallRecord[]) {
  const approvedJson =
    approved === null ? null : { digest: approved.digest, max_requests: approved.maxRequests, max_cost_usd: approved.maxCostUsd };
  return {
    gateway: gatewayName,
    prices: { source: PRICE_TABLE.source, read_on: PRICE_TABLE.readOn },
    approved: approvedJson,
    stages: stageCostRows(records).map((row) => stageRowJson(row)),
    total_cost_usd: totalCostUsd(records),
    calls: records.map((record) => callRecordJson(record)),
  };
}

export async function writeJsonFile(path: string, value: unknown): Promise<void> {
  await writeFile(path, JSON.stringify(value, null, 2) + '\n');
}

// Adds one line of JSON to the end of the file, creating the file if needed.
export async function appendJsonLine(path: string, value: unknown): Promise<void> {
  await appendFile(path, JSON.stringify(value) + '\n');
}

export interface UnwritablePlace {
  path: string;
  code: string;
}

// Writes a small file into the folder and removes it again.
async function probeFolder(folder: string): Promise<void> {
  const probePath = join(folder, `.briefrender-write-check-${randomUUID()}`);
  await writeFile(probePath, 'write check\n');
  await rm(probePath);
}

// Checks, before a paid run sends anything, that the folder can hold the plan files and
// the reply cache: a reply that arrives and cannot be saved has been paid for and is lost.
// Returns where and why it cannot, or null when it can.
export async function findUnwritablePlace(folder: string): Promise<UnwritablePlace | null> {
  const cacheFolder = join(folder, REPLY_CACHE_FOLDER);
  const steps: { place: string; check: () => Promise<unknown> }[] = [
    { place: cacheFolder, check: () => mkdir(cacheFolder, { recursive: true }) },
    { place: cacheFolder, check: () => probeFolder(cacheFolder) },
    { place: folder, check: () => probeFolder(folder) },
  ];
  for (const step of steps) {
    try {
      await step.check();
    } catch (error) {
      const fileError = fileSystemError(error);
      if (fileError === null) throw error;
      return { path: fileError.path ?? step.place, code: fileError.code };
    }
  }
  return null;
}

// A Node file-system error (it has a `code` such as ENOENT), or null for anything else.
export function fileSystemError(error: unknown): { code: string; path: string | undefined } | null {
  if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'string') {
    return null;
  }
  const path = 'path' in error && typeof error.path === 'string' ? error.path : undefined;
  return { code: error.code, path };
}
