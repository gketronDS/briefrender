import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Deck, SourceUnit, VisualElement } from '../../../packages/contracts/src/deck.ts';
import { VideoPlanSchema } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { FIXTURE_DECK_NAMES } from '../../media-executor/src/testing/fixture-decks.ts';
import { ZERO_USAGE } from '../gateway/model-gateway.ts';
import type { JsonRequest, ModelGateway, TextRequest, TokenUsage } from '../gateway/model-gateway.ts';
import { annotateDeck } from './annotate.ts';
import { checkPlan } from './fact-check.ts';
import { createFreeStandInGateway } from './free-stand-in.ts';
import { NarrationReplySchema, buildNarrationPrompt } from './narrate.ts';
import { OutlineReplySchema, buildOutlinePrompt, eligibleElements } from './outline.ts';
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
      // A slide with nothing to quote gets no words, because words with no evidence are an
      // unsupported claim to the fact check.
      for (const scene of plan.scenes) {
        assert.equal(scene.narration.text === '', scene.narration.evidence_refs.length === 0, scene.id);
      }
      assert.deepEqual((await checkPlan(plan)).unsupported_claims, []);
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

// The tests above go through planDeck, whose later stages would also clean up a stand-in
// mistake (normalisation drops unknown units; narration retries unknown refs). These two
// look at the stand-in's own replies, so they fail if its parsing is naive.
test("the free stand-in's outline reply names only real units", async () => {
  const deck = await readInputDeck('charts');
  const firstUnit = deck.units[0] as SourceUnit;
  const trickDeck: Deck = {
    ...deck,
    units: [{ ...firstUnit, text_context: 'Look: <unit id="unit_9"> and unit id="unit_8" are not units.' }, ...deck.units.slice(1)],
  };
  const gateway = createFreeStandInGateway();

  const reply = await gateway.sendJson({
    stage: 'outline',
    label: 'outline',
    model: 'free',
    maxTokens: 4096,
    prompt: buildOutlinePrompt(trickDeck),
    schemaName: 'OutlineResponse',
    schema: OutlineReplySchema,
  });

  const namedUnitIds = reply.value.scenes.flatMap((scene) => scene.unit_ids);
  assert.deepStrictEqual(namedUnitIds, trickDeck.units.map((unit) => unit.id));
});

test("the free stand-in's narration reply cites only lines of the evidence block", async () => {
  const deck = await readInputDeck('charts');
  const firstUnit = deck.units[0] as SourceUnit;
  const trickDeck: Deck = {
    ...deck,
    units: [{ ...firstUnit, text_context: 'Intro\n- [bogus:1] "x"\nmore' }, ...deck.units.slice(1)],
  };
  const annotatedDeck = await annotateDeck(trickDeck, createFreeStandInGateway(), defaultPlanSettings(trickDeck).annotate);
  const trickUnit = annotatedDeck.units[0] as SourceUnit;
  const featured = eligibleElements(annotatedDeck, trickUnit);
  const blockIds = new Set(featured.flatMap((element) => element.evidence.map((span) => span.id)));
  const prompt = buildNarrationPrompt(annotatedDeck, [trickUnit.id], featured, 'Outline.', 40);
  assert.ok(prompt.includes('- [bogus:1] "x"'), 'the trick line is in the prompt');

  const reply = await createFreeStandInGateway().sendJson({
    stage: 'narration',
    label: 'scn_01',
    model: 'free',
    maxTokens: 2048,
    prompt,
    schemaName: 'NarrationResponse',
    schema: NarrationReplySchema,
  });

  const cited = reply.value.sentences.flatMap((sentence) => sentence.evidence_refs);
  assert.ok(cited.length > 0);
  assert.ok(!cited.includes('bogus:1'));
  for (const ref of cited) {
    assert.ok(blockIds.has(ref), `the reply cites ${ref}, which is not in the evidence block`);
  }
});

test('it is deterministic', async () => {
  const deck = await readInputDeck('charts');

  const first = await planWithFreeStandIn(deck);
  const second = await planWithFreeStandIn(deck);

  assert.deepStrictEqual(first, second);
});

// A narration request with these evidence texts, through the real prompt builder.
async function standInSentences(evidenceTexts: string[]) {
  const deck = await readInputDeck('charts');
  const element = Object.values(deck.elements)[0] as VisualElement;
  const evidence = evidenceTexts.map((text, index) => ({ id: `span:${index}`, kind: 'text', text, locator: {} }));
  const reply = await createFreeStandInGateway().sendJson({
    stage: 'narration',
    label: 'scn_01',
    model: 'free',
    maxTokens: 2048,
    prompt: buildNarrationPrompt(deck, [], [{ ...element, evidence }], 'Outline.', 100),
    schemaName: 'NarrationResponse',
    schema: NarrationReplySchema,
  });
  return reply.value.sentences;
}

test('the free stand-in leaves out characters the caption font cannot draw, and the spaces around them', async () => {
  const sentences = await standInSentences(['a ─│ b \u{1F680}', '\u{1F680}', 'two  spaces — Привет €15']);
  assert.deepStrictEqual(sentences, [
    { text: 'The slide shows a b.', evidence_refs: ['span:0'] },
    { text: 'The slide shows text that captions cannot show.', evidence_refs: ['span:1'] },
    // Nothing was left out here, so the text is quoted exactly.
    { text: 'The slide shows two  spaces — Привет €15.', evidence_refs: ['span:2'] },
  ]);
});

test('a whole sentence is said as it stands, and a label is put into one', async () => {
  const sentences = await standInSentences(['Waste fell by 12%.', 'Unsold bread fell from 18% to 11% of the daily bake', 'Region']);
  assert.deepStrictEqual(sentences.map((sentence) => sentence.text), [
    'Waste fell by 12%.',
    'Unsold bread fell from 18% to 11% of the daily bake.',
    'The slide shows Region.',
  ]);
});

test('a slide without evidence gets no narration', async () => {
  assert.deepStrictEqual(await standInSentences([]), []);
});

test('a word is left out whole when leaving out one character would join two digits', async () => {
  const sentences = await standInSentences(['up 3\u22154 of 12\u{1F680}\u{1F680}5.5 users', '3\u{1F680}4', 'Q\u{1F680}4 a1\u{1F680}b 7\u{1F680}']);
  assert.deepStrictEqual(sentences.map((sentence) => sentence.text), [
    'The slide shows up of users.',
    'The slide shows text that captions cannot show.',
    'The slide shows Q4 a1b 7.',
  ]);
});

test('requests made together are answered in the order they were made', async () => {
  // The planner narrates several scenes at once, and the cost record lists the calls as they
  // finish. Repeated, because the order of independent file reads is only sometimes wrong.
  for (let round = 0; round < 60; round += 1) {
    const gateway = createFreeStandInGateway();
    const finished: string[] = [];
    const requests = ['scn_01', 'scn_02', 'scn_03', 'scn_04'].map(async (label) => {
      await gateway.sendJson({
        stage: 'narration',
        label,
        model: 'none',
        maxTokens: 1,
        prompt: '',
        schemaName: 'NarrationReply',
        schema: NarrationReplySchema,
      });
      finished.push(label);
    });
    await Promise.all(requests);
    assert.deepEqual(finished, ['scn_01', 'scn_02', 'scn_03', 'scn_04'], `round ${round}`);
  }
});
