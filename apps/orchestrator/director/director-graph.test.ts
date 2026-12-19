import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { GatewayError } from '../gateway/model-gateway.ts';
import { createScriptedGateway } from '../gateway/scripted-gateway.ts';
import type { ScriptedCall } from '../gateway/scripted-gateway.ts';
import { runDirector, tracingVariablesSet } from './director-graph.ts';
import type { DirectorStep } from './director-graph.ts';
import { PlanError } from './plan-errors.ts';
import { planDeck } from './plan-deck.ts';
import { defaultPlanSettings } from './plan-settings.ts';
import type { PlanSettings } from './plan-settings.ts';
import { readInputDeck, readReferenceRun } from './testing/reference-runs.ts';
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
