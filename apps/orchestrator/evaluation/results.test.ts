import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFreeStandInGateway } from '../director/free-stand-in.ts';
import { NARRATION_PROMPT_VERSION } from '../director/narrate.ts';
import type { ModelGateway } from '../gateway/model-gateway.ts';
import { DatasetManifestSchema } from './case-schema.ts';
import { STAND_IN_NOTE, resultLines, resultsJson } from './results.ts';
import { runDataset } from './run-dataset.ts';
import { sampleCase, sampleManifest } from './testing/sample-dataset.ts';

const undrawable = sampleCase('undrawable');
undrawable.brief.slides[0]!.heading = '日本';
const cases = [sampleCase('fine'), undrawable];
const dataset = { manifest: DatasetManifestSchema.parse(sampleManifest(['fine', 'undrawable'])), cases };
const startedAt = new Date('2026-01-02T03:04:05Z');

async function resultsWith(gateway: ModelGateway) {
  const runs = await runDataset(dataset, gateway);
  return { runs, results: resultsJson(dataset, gateway.name, runs, startedAt) };
}

test('the results name the dataset, the gateway, the models and the prompt versions', async () => {
  const { results } = await resultsWith(createFreeStandInGateway());
  assert.deepEqual(results.dataset, { id: 'sample-dataset', version: 3 });
  assert.equal(results.gateway, 'free-stand-in');
  assert.equal(results.models_called, false);
  assert.deepEqual(Object.keys(results.models), ['annotate', 'outline', 'narration']);
  assert.equal(results.prompt_versions['plan.narration'], NARRATION_PROMPT_VERSION);
  assert.equal(results.started_at, '2026-01-02T03:04:05.000Z');
  assert.equal(results.note, STAND_IN_NOTE);
});

test('every case is in the results, and one that could not run has no checks', async () => {
  const { results } = await resultsWith(createFreeStandInGateway());
  const [fine, broken] = results.cases;
  assert.equal(fine?.status, 'checked');
  assert.equal(fine?.checks.length, 6);
  assert.equal(fine?.narrations?.length, 2);
  assert.equal(broken?.status, 'could_not_run');
  assert.equal(broken?.problem?.code, 'characters_not_drawable');
  assert.deepEqual(broken?.checks, []);
  assert.deepEqual(results.totals.cases, { listed: 2, checked: 1, could_not_run: 1 });
});

test('tokens and cost are added up per case and in total', async () => {
  const standIn = createFreeStandInGateway();
  const billed: ModelGateway = {
    name: 'anthropic',
    sendText: standIn.sendText,
    async sendJson(request) {
      const reply = await standIn.sendJson(request);
      return { ...reply, usage: { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } };
    },
  };
  const { results, runs } = await resultsWith(billed);
  // One outline and two scenes, a million tokens each at the price of the default model.
  const expectedCost = runs[0]!.calls.reduce((sum, call) => sum + call.costUsd, 0);
  assert.ok(expectedCost > 0);
  assert.equal(results.cases[0]?.usage.input_tokens, 3_000_000);
  assert.equal(results.cases[0]?.usage.cost_usd, expectedCost);
  assert.equal(results.totals.usage.cost_usd, expectedCost);
  assert.equal(results.totals.usage.requests, 3);
  assert.equal(results.models_called, true);
  assert.equal(results.note, null);
});

test('the printed lines say what the stand-in is for and give no score', async () => {
  const { runs } = await resultsWith(createFreeStandInGateway());
  const printed = resultLines('free-stand-in', runs).join('\n');
  assert.match(printed, /The stand-in checks the machinery, not quality/);
  assert.match(printed, /fine: 2 scenes/);
  assert.match(printed, /undrawable: could not run/);
  assert.match(printed, /2 cases: 1 checked, 1 could not run\./);
  assert.doesNotMatch(printed, /score of|%|\d+ (of|out of) \d+|\d+ passed/i);
});
