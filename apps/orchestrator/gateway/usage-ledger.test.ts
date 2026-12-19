import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withBudgetGuard } from './budget-guard.ts';
import { withReplyCache } from './reply-cache.ts';
import { createScriptedGateway } from './scripted-gateway.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GatewayError, ZERO_USAGE, type ModelGateway, type ModelReply, type TextRequest, type TokenUsage } from './model-gateway.ts';
import { PRICE_TABLE } from './model-prices.ts';
import {
  createUsageLedger,
  dollarsRoundedUp,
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
  assert.equal(record?.outcome, 'ok');
  assert.equal(record?.usageKnown, true);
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

function gatewayFailingWith(error: Error): ModelGateway {
  return {
    name: 'scripted',
    async sendText() {
      throw error;
    },
    async sendJson() {
      throw error;
    },
  };
}

test('a failed call with usage is recorded with that usage and its cost, and rethrown unchanged', async () => {
  const error = new GatewayError('invalid_reply', 'Bad JSON.', { usage });
  const ledger = createUsageLedger();

  await assert.rejects(withUsageLedger(gatewayFailingWith(error), ledger).sendText(request), (thrown) => thrown === error);

  assert.equal(ledger.records.length, 1);
  const [failed] = ledger.records;
  assert.equal(failed?.outcome, 'failed');
  assert.equal(failed?.usageKnown, true);
  assert.deepEqual(failed?.usage, usage);
  assert.equal(failed?.costUsd, (1000 * 2 + 500 * 10) / 1e6);
});

test('a failed call without usage is recorded with zero usage, cost 0 and usageKnown false', async () => {
  const error = new GatewayError('timeout', 'No answer.');
  const ledger = createUsageLedger();

  await assert.rejects(withUsageLedger(gatewayFailingWith(error), ledger).sendText(request), (thrown) => thrown === error);

  const [failed] = ledger.records;
  assert.equal(failed?.outcome, 'failed');
  assert.equal(failed?.usageKnown, false);
  assert.deepEqual(failed?.usage, ZERO_USAGE);
  assert.equal(failed?.costUsd, 0);
});

test('an error that is not a GatewayError is recorded as a failure with unknown usage', async () => {
  const ledger = createUsageLedger();
  await assert.rejects(withUsageLedger(gatewayFailingWith(new Error('boom')), ledger).sendText(request), /boom/);
  assert.equal(ledger.records[0]?.usageKnown, false);
});

function record(overrides: Partial<ModelCallRecord>): ModelCallRecord {
  return {
    stage: 'narration',
    label: 'scn_01',
    model: 'claude-sonnet-5-5',
    fromCache: false,
    outcome: 'ok',
    usageKnown: true,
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

test('stageCostRows counts failed calls as sent and separately as failed', () => {
  const rows = stageCostRows([
    record({ label: 'scn_01' }),
    record({ label: 'scn_02', outcome: 'failed', usageKnown: false, usage: ZERO_USAGE, costUsd: 0 }),
    record({ label: 'scn_03', outcome: 'failed', usageKnown: true, costUsd: 0.007 }),
  ]);

  assert.equal(rows[0]?.requestsSent, 3);
  assert.equal(rows[0]?.failedRequests, 2);
  assert.equal(rows[0]?.failedRequestsOfUnknownCost, 1);
});

test('formatCostTable adds one line for failed requests of unknown cost', () => {
  const failedUnknown = record({ outcome: 'failed', usageKnown: false, usage: ZERO_USAGE, costUsd: 0 });
  const oneFailed = formatCostTable(stageCostRows([record({}), failedUnknown]), PRICE_TABLE);
  assert.deepEqual(oneFailed, [
    'Stage      Model               Sent  Cached  Input tok  Output tok  Cost',
    'narration  claude-sonnet-5-5   2     0       1000       500         $0.0070',
    'Total                          2     0       1000       500         $0.0070',
    '1 failed request may have been billed; its cost is not included.',
    'Prices: Anthropic documentation (pricing), read 2026-12-18.',
  ]);

  const twoFailed = formatCostTable(stageCostRows([failedUnknown, failedUnknown]), PRICE_TABLE);
  assert.ok(twoFailed.includes('2 failed requests may have been billed; their cost is not included.'));

  // A failed call whose usage is known adds no line: its cost is in the table.
  const knownFailure = record({ outcome: 'failed', usageKnown: true });
  const noWarning = formatCostTable(stageCostRows([knownFailure]), PRICE_TABLE);
  assert.equal(noWarning.length, 4);
});

test('a request refused before sending leaves no record', async () => {
  const error = new GatewayError('over_approved_budget', 'Not approved.');
  const ledger = createUsageLedger();

  await assert.rejects(withUsageLedger(gatewayFailingWith(error), ledger).sendText(request), (thrown) => thrown === error);

  assert.deepEqual(ledger.records, []);
});

test('a failed send that may have reached the provider is still recorded', async () => {
  const ledger = createUsageLedger();

  await assert.rejects(
    withUsageLedger(gatewayFailingWith(new GatewayError('provider_error', 'HTTP 529.')), ledger).sendText(request),
  );

  assert.equal(ledger.records.length, 1);
  assert.equal(ledger.records[0]?.outcome, 'failed');
  assert.equal(ledger.records[0]?.usageKnown, false);
});

test('ledger over cache over guard: a refused second request is not counted as sent or as possibly billed', async (t) => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'ledger-composition-test-'));
  t.after(() => rm(cacheDir, { recursive: true, force: true }));
  const otherRequest: TextRequest = { ...request, label: 'scn_03', prompt: 'Say something else.' };
  const scripted = createScriptedGateway([
    { prompt: request.prompt, reply: 'one' },
    { prompt: otherRequest.prompt, reply: 'two' },
  ]);
  const ledger = createUsageLedger();
  const gateway = withUsageLedger(
    withReplyCache(withBudgetGuard(scripted, { maxRequests: 1, maxCostUsd: 100 }), cacheDir),
    ledger,
  );

  await gateway.sendText(request);
  await assert.rejects(
    gateway.sendText(otherRequest),
    (error) => error instanceof GatewayError && error.code === 'over_approved_budget',
  );

  assert.equal(ledger.records.length, 1);
  const lines = formatCostTable(stageCostRows(ledger.records), PRICE_TABLE);
  assert.equal(lines.some((line) => line.includes('may have been billed')), false);
  assert.equal(stageCostRows(ledger.records)[0]?.requestsSent, 1);
  assert.match(lines[2] ?? '', /^Total {26}1 /);
});

test('a failure whose usage is not usable is recorded with unknown cost', async () => {
  for (const inputTokens of [Number.POSITIVE_INFINITY, -5000]) {
    const error = new GatewayError('invalid_reply', 'Odd usage.', { usage: { ...usage, inputTokens } });
    const ledger = createUsageLedger();

    await assert.rejects(withUsageLedger(gatewayFailingWith(error), ledger).sendText(request), (thrown) => thrown === error);

    const [failed] = ledger.records;
    assert.equal(failed?.costUsd, 0, String(inputTokens));
    assert.equal(failed?.usageKnown, false);
    assert.deepEqual(failed?.usage, ZERO_USAGE);
  }
});

test('dollarsRoundedUp never shows less than the amount', () => {
  assert.equal(dollarsRoundedUp(0.0412), '$0.0412');
  assert.equal(dollarsRoundedUp(0.04121), '$0.0413');
  assert.equal(dollarsRoundedUp(0.0000001), '$0.0001');
  assert.equal(dollarsRoundedUp(0), '$0.0000');
});
