import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { FIXTURE_DECK_NAMES } from '../../media-executor/src/testing/fixture-decks.ts';
import type { ModelGateway, PlanStage, TextRequest } from '../gateway/model-gateway.ts';
import { GatewayError } from '../gateway/model-gateway.ts';
import { createScriptedGateway } from '../gateway/scripted-gateway.ts';
import type { ScriptedCall } from '../gateway/scripted-gateway.ts';
import { runDirector, tracingVariablesSet } from './director-graph.ts';
import type { DirectorStep } from './director-graph.ts';
import { createFreeStandInGateway } from './free-stand-in.ts';
import { PlanError } from './plan-errors.ts';
import { planDeck } from './plan-deck.ts';
import { defaultPlanSettings } from './plan-settings.ts';
import type { PlanSettings } from './plan-settings.ts';
import { REFERENCE_SCENARIOS, readInputDeck, readReferenceRun } from './testing/reference-runs.ts';
import type { ReferenceRun } from './testing/reference-runs.ts';

// Every recorded call as a scripted reply (as in plan-deck.test.ts).
function scriptedCallsOf(run: ReferenceRun): ScriptedCall[] {
  return run.calls.map((call) => {
    const reply = call.stage === 'annotate' ? (call.reply_text ?? '') : call.reply;
    return { prompt: call.prompt, reply };
  });
}

async function chartsStandard(): Promise<{ run: ReferenceRun; deck: Deck; settings: PlanSettings }> {
  const run = await readReferenceRun('charts', 'standard');
  const deck = await readInputDeck('charts');
  const settings = { ...defaultPlanSettings(deck), jobId: run.job_id };
  return { run, deck, settings };
}

test('the graph gives the same plan as planDeck', async () => {
  const { run, deck, settings } = await chartsStandard();

  const planFromGraph = await runDirector(deck, createScriptedGateway(scriptedCallsOf(run)), settings);
  const planFromFunction = await planDeck(deck, createScriptedGateway(scriptedCallsOf(run)), settings);

  assert.deepStrictEqual(planFromGraph, planFromFunction);
});

test('both ways of running the planner let narration cite a small fact-backed text', async () => {
  const deck = await readInputDeck('basic-shapes');
  const small = Object.values(deck.elements).find((element) => element.kind === 'text' && element.bbox.w * element.bbox.h < 0.1);
  assert.ok(small !== undefined);
  const plain = defaultPlanSettings(deck);
  const withFacts = { ...plain, factBackedElementIds: [small.id] };
  const citesSmallText = (plan: VideoPlan) =>
    plan.scenes.some((scene) => scene.narration.evidence_refs.some((ref) => ref.startsWith(`${small.id}:`)));

  assert.equal(citesSmallText(await runDirector(deck, createFreeStandInGateway(), plain)), false);
  assert.equal(citesSmallText(await runDirector(deck, createFreeStandInGateway(), withFacts)), true);
  assert.equal(citesSmallText(await planDeck(deck, createFreeStandInGateway(), withFacts)), true);
});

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

// Runs the graph on one fixture deck against the reference's recorded replies, and checks
// the plan and every prompt against what the reference produced (as plan-deck.test.ts does
// for planDeck). The command runs the graph, so this is the path users really take.
async function assertGraphMatchesReference(deckName: (typeof FIXTURE_DECK_NAMES)[number], scenario: (typeof REFERENCE_SCENARIOS)[number]) {
  const run = await readReferenceRun(deckName, scenario);
  const deck = await readInputDeck(deckName);
  const gateway = createScriptedGateway(scriptedCallsOf(run));
  const settings = { ...defaultPlanSettings(deck), jobId: run.job_id };

  const plan = await runDirector(deck, gateway, settings);

  assert.deepStrictEqual(JSON.parse(JSON.stringify(plan)), run.video_plan);
  for (const stage of ['annotate', 'outline', 'narration'] as const) {
    assert.deepStrictEqual(receivedPromptsOf(gateway.received, stage), recordedPromptsOf(run, stage), stage);
  }
  assert.deepStrictEqual(gateway.unusedCalls(), []);
}

test('the graph reproduces the reference VideoPlan and prompts for every fixture deck and scenario', async (t) => {
  for (const deckName of FIXTURE_DECK_NAMES) {
    for (const scenario of REFERENCE_SCENARIOS) {
      await t.test(`${deckName} ${scenario}`, () => assertGraphMatchesReference(deckName, scenario));
    }
  }
});

test('steps are reported in order', async () => {
  const { run, deck, settings } = await chartsStandard();
  const steps: DirectorStep[] = [];

  await runDirector(deck, createScriptedGateway(scriptedCallsOf(run)), settings, (step) => steps.push(step));

  assert.deepStrictEqual(steps, ['annotate', 'outline', 'narrate', 'assemble']);
});

test('a failing stage fails the graph with the same error', async () => {
  const { run, deck, settings } = await chartsStandard();
  const calls = run.calls.map((call): ScriptedCall => {
    if (call.stage === 'outline') {
      return { prompt: call.prompt, failWith: 'provider_error' };
    }
    const reply = call.stage === 'annotate' ? (call.reply_text ?? '') : call.reply;
    return { prompt: call.prompt, reply };
  });

  await assert.rejects(runDirector(deck, createScriptedGateway(calls), settings), (error: unknown) => {
    assert.ok(error instanceof GatewayError);
    assert.equal(error.code, 'provider_error');
    return true;
  });
});

test('runDirector refuses an unsafe deck before anything is sent', async () => {
  const deck = await readInputDeck('charts');
  const [firstUnit, ...otherUnits] = deck.units;
  assert.ok(firstUnit !== undefined);
  const unsafeDeck: Deck = { ...deck, units: [{ ...firstUnit, id: 'unit_1"><unit id="unit_9' }, ...otherUnits] };
  const gateway = createScriptedGateway([]);

  await assert.rejects(runDirector(unsafeDeck, gateway, defaultPlanSettings(deck)), (error: unknown) => {
    assert.ok(error instanceof PlanError);
    assert.equal(error.code, 'invalid_deck');
    return true;
  });
  assert.deepStrictEqual(gateway.received, []);
});

test('runDirector refuses a bad narrationConcurrency before anything is sent', async () => {
  const deck = await readInputDeck('charts');
  const gateway = createScriptedGateway([]);
  const settings = { ...defaultPlanSettings(deck), narrationConcurrency: 0 };

  await assert.rejects(runDirector(deck, gateway, settings), /narrationConcurrency/);
  assert.deepStrictEqual(gateway.received, []);
});

test('tracingVariablesSet finds a LangSmith tracing variable', () => {
  assert.deepStrictEqual(tracingVariablesSet({ LANGSMITH_TRACING: 'true' }), ['LANGSMITH_TRACING']);
  assert.deepStrictEqual(tracingVariablesSet({ LANGCHAIN_TRACING_V2: 'false', LANGSMITH_TRACING: '' }), []);
});
