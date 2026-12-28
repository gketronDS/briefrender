// The files the `plan` command writes into the deck's folder: plan.json and
// plan-cost.json, and the check that the folder can hold them before a paid run.
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { findOutsideLink, writeFileAtomically } from '../../media-executor/src/job-files.ts';
import type { BudgetGuardCount } from '../../orchestrator/gateway/budget-guard.ts';
import type { ModelGateway } from '../../orchestrator/gateway/model-gateway.ts';
import { PRICE_TABLE } from '../../orchestrator/gateway/model-prices.ts';
import { stageCostRows } from '../../orchestrator/gateway/usage-ledger.ts';
import type { ModelCallRecord, StageCostRow } from '../../orchestrator/gateway/usage-ledger.ts';

export const REPLY_CACHE_FOLDER = 'model-replies';

// Beside plan.json: what `plan` wrote last (see written-plan.ts).
export const PLAN_FINGERPRINT_FILE = 'plan-written.json';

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

// What the budget guard counted against the approval. total_cost_usd adds up only the
// costs that are known; this also counts the whole ceiling of every request whose cost
// is not known (it failed without a usage report, or it was still in flight), so it is
// never below what the provider can bill.
function countedJson(counted: BudgetGuardCount) {
  return {
    requests_sent: counted.requestsSent,
    requests_in_flight: counted.requestsInFlight,
    cost_usd: counted.countedCostUsd,
  };
}

// `approved` and `counted` are null for the free stand-in, which has no approval and no guard.
export function costFileJson(
  gatewayName: ModelGateway['name'],
  approved: ApprovedRun | null,
  counted: BudgetGuardCount | null,
  records: ModelCallRecord[],
) {
  const approvedJson =
    approved === null ? null : { digest: approved.digest, max_requests: approved.maxRequests, max_cost_usd: approved.maxCostUsd };
  return {
    gateway: gatewayName,
    prices: { source: PRICE_TABLE.source, read_on: PRICE_TABLE.readOn },
    approved: approvedJson,
    stages: stageCostRows(records).map((row) => stageRowJson(row)),
    total_cost_usd: totalCostUsd(records),
    counted_against_approval: counted === null ? null : countedJson(counted),
    calls: records.map((record) => callRecordJson(record)),
  };
}

export async function writeJsonFile(path: string, value: unknown): Promise<void> {
  await writeFileAtomically(path, JSON.stringify(value, null, 2) + '\n');
}

// Adds one line of JSON to the end of the file, creating the file if needed.
export async function appendJsonLine(path: string, value: unknown): Promise<void> {
  await appendFile(path, JSON.stringify(value) + '\n');
}

// Everything a run writes into the folder: the free stand-in writes only the first three.
const STAND_IN_OUTPUTS = ['plan.json', 'plan-cost.json', PLAN_FINGERPRINT_FILE];
const PAID_RUN_OUTPUTS = [...STAND_IN_OUTPUTS, 'plan-cost-history.jsonl', REPLY_CACHE_FOLDER];

// The path of an output that is a link out of the folder, or null. Looked for before the first
// request, because a paid run must be able to keep what it pays for.
export async function findPlanOutputLink(folder: string, mode: 'stand-in' | 'confirm-cost'): Promise<string | null> {
  if (mode === 'stand-in') {
    return findOutsideLink(folder, STAND_IN_OUTPUTS);
  }
  return findPaidOutputLink(folder, PAID_RUN_OUTPUTS);
}

// The same for any paid run: `outputs` is everything it writes, with the reply cache.
export async function findPaidOutputLink(folder: string, outputs: readonly string[]): Promise<string | null> {
  // The folders inside the reply cache are looked at only once the cache itself is known to be
  // no link out of the job folder.
  return (await findOutsideLink(folder, outputs)) ?? findOutsideLink(folder, await replyFolders(folder));
}

// The reply cache keeps each reply in a folder named after the first two characters of its key.
// Capitals count too: a file system that ignores case, as on a Mac, takes A7 for a7.
async function replyFolders(folder: string): Promise<string[]> {
  try {
    const names = await readdir(join(folder, REPLY_CACHE_FOLDER));
    return names.filter((name) => /^[0-9a-f]{2}$/i.test(name)).map((name) => join(REPLY_CACHE_FOLDER, name));
  } catch (error) {
    // No cache yet, or one that cannot be listed. findUnwritablePlace reports the second.
    if (fileSystemError(error) === null) throw error;
    return [];
  }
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
