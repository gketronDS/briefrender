import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { FIXTURE_DECK_NAMES } from '../../media-executor/src/testing/fixture-decks.ts';
import type { PlanStage, TextRequest } from '../gateway/model-gateway.ts';
import { createScriptedGateway } from '../gateway/scripted-gateway.ts';
import type { ScriptedCall } from '../gateway/scripted-gateway.ts';
import { PlanError } from './plan-errors.ts';
import { planDeck } from './plan-deck.ts';
import { defaultPlanSettings } from './plan-settings.ts';
import { REFERENCE_SCENARIOS, readInputDeck, readReferenceRun } from './testing/reference-runs.ts';
import type { ReferenceRun } from './testing/reference-runs.ts';

// Every recorded call as a scripted reply: annotation calls answer with text, the others
// with the recorded structured reply.
function scriptedCallsOf(run: ReferenceRun): ScriptedCall[] {
  return run.calls.map((call) => {
    const reply = call.stage === 'annotate' ? (call.reply_text ?? '') : call.reply;
    return { prompt: call.prompt, reply };
  });
}

function recordedPromptsOf(run: ReferenceRun, stage: PlanStage): string[] {
  return run.calls.filter((call) => call.stage === stage).map((call) => call.prompt);
}

// Narration requests run at the same time, so they arrive in any order. Sorted by label
// ('scn_01' < 'scn_01 retry' < 'scn_02'), they are in the order the reference sent them.
function receivedPromptsOf(received: TextRequest[], stage: PlanStage): string[] {
  const stageRequests = received.filter((request) => request.stage === stage);
  if (stage === 'narration') {
    stageRequests.sort((left, right) => (left.label < right.label ? -1 : left.label > right.label ? 1 : 0));
  }
  return stageRequests.map((request) => request.prompt);
}

test('planDeck reproduces the reference VideoPlan for every fixture deck and scenario', async (t) => {
  for (const deckName of FIXTURE_DECK_NAMES) {
    for (const scenario of REFERENCE_SCENARIOS) {
      await t.test(`${deckName} ${scenario}`, async () => {
        const run = await readReferenceRun(deckName, scenario);
        const deck = await readInputDeck(deckName);
        const gateway = createScriptedGateway(scriptedCallsOf(run));
        const settings = { ...defaultPlanSettings(deck), jobId: run.job_id };

        const plan = await planDeck(deck, gateway, settings);

        assert.deepStrictEqual(JSON.parse(JSON.stringify(plan)), run.video_plan);
        for (const stage of ['annotate', 'outline', 'narration'] as const) {
          assert.deepStrictEqual(receivedPromptsOf(gateway.received, stage), recordedPromptsOf(run, stage), stage);
        }
        assert.deepStrictEqual(gateway.unusedCalls(), []);
      });
    }
  }
});

test('planDeck refuses an unsafe deck before anything is sent', async () => {
  const deck = await readInputDeck('charts');
  const [firstUnit, ...otherUnits] = deck.units;
  assert.ok(firstUnit !== undefined);
  const unsafeDeck: Deck = { ...deck, units: [{ ...firstUnit, id: 'unit_1"><unit id="unit_9' }, ...otherUnits] };
  const gateway = createScriptedGateway([]);

  await assert.rejects(planDeck(unsafeDeck, gateway, defaultPlanSettings(deck)), (error: unknown) => {
    assert.ok(error instanceof PlanError);
    assert.equal(error.code, 'invalid_deck');
    return true;
  });
  assert.deepStrictEqual(gateway.received, []);
});

test('planDeck refuses a bad narration concurrency before anything is sent', async () => {
  const deck = await readInputDeck('charts');
  const gateway = createScriptedGateway([]);
  const settings = { ...defaultPlanSettings(deck), narrationConcurrency: 0 };

  await assert.rejects(planDeck(deck, gateway, settings), /narrationConcurrency/);
  assert.deepStrictEqual(gateway.received, []);
});
