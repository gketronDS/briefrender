import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelGateway, ModelReply, TextRequest, TokenUsage } from './model-gateway.ts';
import { PRICE_TABLE } from './model-prices.ts';
import {
  createUsageLedger,
  formatCostTable,
  stageCostRows,
  withUsageLedger,
  type ModelCallRecord,
} from './usage-ledger.ts';

// A hand-made gateway that always answers 'ok' with the given usage.
function gatewayReplying(usage: TokenUsage, fromCache: boolean): ModelGateway {
  async function reply(): Promise<ModelReply<string>> {
    return { value: 'ok', usage, fromCache };
  }
  return { name: 'scripted', sendText: reply, sendJson: reply as ModelGateway['sendJson'] };
}

const request: TextRequest = {
  stage: 'narration',
  label: 'scn_02',
  model: 'claude-sonnet-5-5',
  maxTokens: 2048,
  prompt: 'Say something.',
};

const usage: TokenUsage = { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0 };

test('records one call with its cost', async () => {
  const ledger = createUsageLedger();
  const gateway = withUsageLedger(gatewayReplying(usage, false), ledger);

  const reply = await gateway.sendText(request);

  assert.equal(reply.value, 'ok');
  assert.equal(ledger.records.length, 1);
  const [record] = ledger.records;
  assert.equal(record?.stage, 'narration');
  assert.equal(record?.label, 'scn_02');
  assert.equal(record?.model, 'claude-sonnet-5-5');
  assert.equal(record?.fromCache, false);
  assert.deepEqual(record?.usage, usage);
  assert.equal(record?.costUsd, (1000 * 2 + 500 * 10) / 1e6);
});

test('a reply from the cache costs 0 and is marked', async () => {
  const ledger = createUsageLedger();
  const gateway = withUsageLedger(gatewayReplying(usage, true), ledger);

  await gateway.sendText(request);

  assert.equal(ledger.records[0]?.fromCache, true);
  assert.equal(ledger.records[0]?.costUsd, 0);
});

test('a failed call records nothing', async () => {
  const failing: ModelGateway = {
    name: 'scripted',
    async sendText() {
      throw new Error('boom');
    },
    async sendJson() {
      throw new Error('boom');
    },
  };
  const ledger = createUsageLedger();
  await assert.rejects(withUsageLedger(failing, ledger).sendText(request), /boom/);
  assert.equal(ledger.records.length, 0);
});

function record(overrides: Partial<ModelCallRecord>): ModelCallRecord {
  return {
    stage: 'narration',
    label: 'scn_01',
    model: 'claude-sonnet-5-5',
    fromCache: false,
    usage,
    costUsd: 0.007,
    ...overrides,
  };
}

test('stageCostRows sums per stage in pipeline order', () => {
  const rows = stageCostRows([
    record({ stage: 'narration', label: 'scn_01', costUsd: 0.007 }),
    record({ stage: 'annotate', label: 'el_1_1', model: 'claude-haiku-5-5', costUsd: 0.001 }),
    record({ stage: 'narration', label: 'scn_02', fromCache: true, costUsd: 0 }),
    record({ stage: 'narration', label: 'scn_03', costUsd: 0.007 }),
  ]);

  assert.deepEqual(
    rows.map((row) => row.stage),
    ['annotate', 'narration'], // outline has no record, so it is left out
  );
  const narration = rows[1];
  assert.equal(narration?.requestsSent, 2);
  assert.equal(narration?.repliesFromCache, 1);
  // Tokens count only requests that were sent: a cached reply used none today.
  assert.equal(narration?.inputTokens, 2000);
  assert.equal(narration?.outputTokens, 1000);
  assert.equal(narration?.model, 'claude-sonnet-5-5');
  assert.ok(Math.abs((narration?.costUsd ?? 0) - 0.014) < 1e-12); // float sum, so a tolerance
});

test('formatCostTable prints the header, one row per stage, the total and the price source', () => {
  const rows = stageCostRows([
    record({
      stage: 'annotate',
      model: 'claude-haiku-5-5',
      usage: { ...usage, inputTokens: 2000, outputTokens: 300 },
      costUsd: 0.0003,
    }),
    record({ stage: 'narration', usage: { ...usage, inputTokens: 1000, outputTokens: 500 }, costUsd: 0.007 }),
    record({ stage: 'narration', label: 'scn_02', fromCache: true, costUsd: 0 }),
  ]);

  const lines = formatCostTable(rows, PRICE_TABLE);

  assert.deepEqual(lines, [
    'Stage      Model               Sent  Cached  Input tok  Output tok  Cost',
    'annotate   claude-haiku-5-5    1     0       2000       300         $0.0003',
    'narration  claude-sonnet-5-5   1     1       1000       500         $0.0070',
    'Total                          2     1       3000       800         $0.0073',
    'Prices: Anthropic documentation (pricing), read 2026-12-18.',
  ]);
});
