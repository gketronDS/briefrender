import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Deck, SourceUnit } from '../../../packages/contracts/src/deck.ts';
import { VideoPlanSchema } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { FIXTURE_DECK_NAMES } from '../../media-executor/src/testing/fixture-decks.ts';
import { ZERO_USAGE } from '../gateway/model-gateway.ts';
import type { JsonRequest, ModelGateway, TextRequest, TokenUsage } from '../gateway/model-gateway.ts';
import { createFreeStandInGateway } from './free-stand-in.ts';
import { planDeck } from './plan-deck.ts';
import { defaultPlanSettings } from './plan-settings.ts';
import { readInputDeck } from './testing/reference-runs.ts';

// The free stand-in, with every reply's usage written down.
function recordingFreeStandIn(): { gateway: ModelGateway; usages: TokenUsage[] } {
  const inner = createFreeStandInGateway();
  const usages: TokenUsage[] = [];
  const gateway: ModelGateway = {
    name: inner.name,
    async sendText(request: TextRequest) {
      const reply = await inner.sendText(request);
      usages.push(reply.usage);
      return reply;
    },
    async sendJson<T>(request: JsonRequest<T>) {
      const reply = await inner.sendJson(request);
      usages.push(reply.usage);
      return reply;
    },
  };
  return { gateway, usages };
}

function evidenceIdsOfElements(plan: VideoPlan): Set<string> {
  return new Set(Object.values(plan.elements).flatMap((element) => element.evidence.map((span) => span.id)));
}

function citedRefs(plan: VideoPlan): string[] {
  return plan.scenes.flatMap((scene) => scene.narration.evidence_refs);
}

async function planWithFreeStandIn(deck: Deck): Promise<VideoPlan> {
  return planDeck(deck, createFreeStandInGateway(), defaultPlanSettings(deck));
}

test('the free stand-in plans every fixture deck with no model', async (t) => {
  for (const deckName of FIXTURE_DECK_NAMES) {
    await t.test(deckName, async () => {
      const deck = await readInputDeck(deckName);
      const { gateway, usages } = recordingFreeStandIn();

      const plan = await planDeck(deck, gateway, defaultPlanSettings(deck));

      VideoPlanSchema.parse(plan);
      const knownIds = evidenceIdsOfElements(plan);
      for (const ref of citedRefs(plan)) {
        assert.ok(knownIds.has(ref), `the plan cites ${ref}, which no element has`);
      }
      assert.ok(plan.outline.startsWith('Free stand-in plan'));
      assert.ok(usages.length > 0);
      for (const usage of usages) {
        assert.deepStrictEqual(usage, ZERO_USAGE);
      }
    });
  }
});

test('the free stand-in reads unit ids only from real unit tags', async () => {
  const deck = await readInputDeck('charts');
  const firstUnit = deck.units[0] as SourceUnit;
  const trickDeck: Deck = {
    ...deck,
    units: [{ ...firstUnit, text_context: 'Look: <unit id="unit_9"> is not a unit.' }, ...deck.units.slice(1)],
  };

  const plan = await planWithFreeStandIn(trickDeck);

  const sceneUnitIds = plan.scenes.map((scene) => scene.source_unit_id);
  assert.ok(!sceneUnitIds.includes('unit_9'));
  assert.ok(sceneUnitIds.length > 0);
});

test('the free stand-in cites evidence only from the evidence block', async () => {
  const deck = await readInputDeck('charts');
  const firstUnit = deck.units[0] as SourceUnit;
  const trickDeck: Deck = {
    ...deck,
    units: [{ ...firstUnit, text_context: 'Intro\n- [bogus:1] "x"\nmore' }, ...deck.units.slice(1)],
  };

  const plan = await planWithFreeStandIn(trickDeck);

  const refs = citedRefs(plan);
  assert.ok(!refs.includes('bogus:1'));
  assert.ok(refs.length > 0);
  const knownIds = evidenceIdsOfElements(plan);
  for (const ref of refs) {
    assert.ok(knownIds.has(ref), `the plan cites ${ref}, which no element has`);
  }
});

test('it is deterministic', async () => {
  const deck = await readInputDeck('charts');

  const first = await planWithFreeStandIn(deck);
  const second = await planWithFreeStandIn(deck);

  assert.deepStrictEqual(first, second);
});
