import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Deck, SourceUnit } from '../../../packages/contracts/src/deck.ts';
import { FIXTURE_DECK_NAMES } from '../../media-executor/src/testing/fixture-decks.ts';
import { GatewayError, requestBody } from '../gateway/model-gateway.ts';
import type { MessagesRequestBody } from '../gateway/model-gateway.ts';
import { PRICE_TABLE } from '../gateway/model-prices.ts';
import { createScriptedGateway } from '../gateway/scripted-gateway.ts';
import type { ScriptedCall } from '../gateway/scripted-gateway.ts';
import { ceilingCostUsd } from '../gateway/token-estimate.ts';
import { PlanError } from './plan-errors.ts';
import { planDeck } from './plan-deck.ts';
import { defaultPlanSettings } from './plan-settings.ts';
import type { PlanSettings } from './plan-settings.ts';
import { formatPreview, previewPlanRun } from './preview.ts';
import type { RunPreview, StagePreview } from './preview.ts';
import { ORDINARY_TEXT_FILLER, WIDEST_TEXT_FILLER, createSizingGateway } from './sizing-gateway.ts';
import { REFERENCE_SCENARIOS, readInputDeck, readReferenceRun } from './testing/reference-runs.ts';
import type { ReferenceRun } from './testing/reference-runs.ts';

function scriptedCallsOf(run: ReferenceRun): ScriptedCall[] {
  return run.calls.map((call) => {
    const reply = call.stage === 'annotate' ? (call.reply_text ?? '') : call.reply;
    return { prompt: call.prompt, reply };
  });
}

function stageOf(preview: RunPreview, stage: StagePreview['stage']): StagePreview {
  const found = preview.stages.find((stagePreview) => stagePreview.stage === stage);
  assert.ok(found !== undefined, `no ${stage} stage in the preview`);
  return found;
}

function totalCeilingUsd(bodies: MessagesRequestBody[]): number {
  return bodies.reduce((sum, body) => sum + ceilingCostUsd(body), 0);
}

async function chartsPreview(settingsChange: Partial<PlanSettings> = {}): Promise<{ deck: Deck; preview: RunPreview }> {
  const deck = await readInputDeck('charts');
  const settings = { ...defaultPlanSettings(deck), ...settingsChange };
  return { deck, preview: await previewPlanRun(deck, settings) };
}

// The annotation request bodies that a sizing run with this filler sends.
async function annotationBodiesWithFiller(deck: Deck, filler: string): Promise<MessagesRequestBody[]> {
  const gateway = createSizingGateway(deck, filler);
  await planDeck(deck, gateway, defaultPlanSettings(deck));
  return gateway.sent.filter((request) => request.stage === 'annotate').map((request) => request.body);
}

test('preview of the charts deck counts the requests', async () => {
  const { preview } = await chartsPreview();

  assert.equal(stageOf(preview, 'annotate').requests, 7);
  assert.equal(stageOf(preview, 'annotate').maxRequests, 7);
  assert.equal(stageOf(preview, 'outline').requests, 1);
  assert.equal(stageOf(preview, 'outline').maxRequests, 1);
  assert.equal(stageOf(preview, 'narration').requests, 3);
  assert.equal(stageOf(preview, 'narration').maxRequests, 6);
  assert.equal(preview.maxRequests, 14);
});

test('the estimate for the charts deck is under 5 cents and the ceiling under 50 cents', async () => {
  const { preview } = await chartsPreview();

  assert.ok(preview.expectedCostUsd > 0 && preview.expectedCostUsd < 0.05, `estimate ${preview.expectedCostUsd}`);
  assert.ok(preview.maxCostUsd > preview.expectedCostUsd && preview.maxCostUsd < 0.5, `ceiling ${preview.maxCostUsd}`);
});

test('the approved ceiling is the number shown', async () => {
  const { preview } = await chartsPreview();
  const sumOfStageCeilings = preview.stages.reduce((sum, stage) => sum + stage.maxCostUsd, 0);

  assert.equal(Number(preview.maxCostUsd.toFixed(4)), preview.maxCostUsd);
  assert.ok(preview.maxCostUsd >= sumOfStageCeilings, `${preview.maxCostUsd} is below ${sumOfStageCeilings}`);
  const totalLine = formatPreview(preview, '/tmp/charts-deck').find((line) => line.startsWith('Total'));
  assert.ok(totalLine?.endsWith(`$${preview.maxCostUsd.toFixed(4)}`));
});

test('the preview is deterministic', async () => {
  const first = await chartsPreview();
  const second = await chartsPreview();

  assert.match(first.preview.digest, /^[0-9a-f]{64}$/);
  assert.equal(first.preview.digest, second.preview.digest);
});

test('the digest changes when the deck, a model, max tokens, the job id or the price date changes', async (t) => {
  const { deck, preview: original } = await chartsPreview();
  const settings = defaultPlanSettings(deck);

  await t.test('the deck', async () => {
    const changedDeck: Deck = { ...deck, units: deck.units.map((unit, index) => (index === 0 ? { ...unit, speaker_notes: 'Changed.' } : unit)) };
    const changed = await previewPlanRun(changedDeck, defaultPlanSettings(changedDeck));
    assert.notEqual(changed.digest, original.digest);
  });
  await t.test('a model', async () => {
    const changed = await previewPlanRun(deck, { ...settings, outline: { ...settings.outline, model: 'claude-opus-5-5' } });
    assert.notEqual(changed.digest, original.digest);
  });
  await t.test('max tokens', async () => {
    const changed = await previewPlanRun(deck, { ...settings, narration: { ...settings.narration, maxTokens: 1024 } });
    assert.notEqual(changed.digest, original.digest);
  });
  await t.test('the job id', async () => {
    const changed = await previewPlanRun(deck, { ...settings, jobId: 'another-job' });
    assert.notEqual(changed.digest, original.digest);
  });
  await t.test('the narration concurrency', async () => {
    const changed = await previewPlanRun(deck, { ...settings, narrationConcurrency: 2 });
    assert.notEqual(changed.digest, original.digest);
  });
  await t.test('the fact-backed elements', async () => {
    const [firstId, secondId] = Object.keys(deck.elements) as [string, string];
    const first = await previewPlanRun(deck, { ...settings, factBackedElementIds: [firstId] });
    const second = await previewPlanRun(deck, { ...settings, factBackedElementIds: [secondId] });
    assert.equal(new Set([original.digest, first.digest, second.digest]).size, 3);
  });
  await t.test('the parts of a block', async () => {
    const changed = await previewPlanRun(deck, { ...settings, blockIdByPartId: { [Object.keys(deck.elements)[0] as string]: 'a chart' } });
    assert.notEqual(changed.digest, original.digest);
  });
  await t.test('the price date', async () => {
    const changedTable = { ...PRICE_TABLE, readOn: '2027-01-01' };
    const changed = await previewPlanRun(deck, settings, changedTable);
    assert.notEqual(changed.digest, original.digest);
  });
});

test('knownRequests are exactly the annotation requests a run sends', async () => {
  const run = await readReferenceRun('charts', 'standard');
  const deck = await readInputDeck('charts');
  const settings = { ...defaultPlanSettings(deck), jobId: run.job_id };
  const preview = await previewPlanRun(deck, settings);
  const gateway = createScriptedGateway(scriptedCallsOf(run));

  await planDeck(deck, gateway, settings);

  const sentAnnotationBodies = gateway.received.filter((request) => request.stage === 'annotate').map((request) => requestBody(request));
  assert.equal(sentAnnotationBodies.length, 7);
  assert.deepStrictEqual(sentAnnotationBodies, preview.knownRequests);
});

test('known requests do not depend on the filler', async () => {
  const { deck, preview } = await chartsPreview();

  const ordinaryBodies = await annotationBodiesWithFiller(deck, ORDINARY_TEXT_FILLER);
  const widestBodies = await annotationBodiesWithFiller(deck, WIDEST_TEXT_FILLER);

  assert.deepStrictEqual(ordinaryBodies, widestBodies);
  assert.deepStrictEqual(ordinaryBodies, preview.knownRequests);
});

test('the ceiling holds for every reference scenario', async (t) => {
  for (const deckName of FIXTURE_DECK_NAMES) {
    for (const scenario of REFERENCE_SCENARIOS) {
      await t.test(`${deckName} ${scenario}`, async () => {
        const run = await readReferenceRun(deckName, scenario);
        const deck = await readInputDeck(deckName);
        const settings = { ...defaultPlanSettings(deck), jobId: run.job_id };
        const preview = await previewPlanRun(deck, settings);
        const gateway = createScriptedGateway(scriptedCallsOf(run));

        await planDeck(deck, gateway, settings);

        const sentBodies = gateway.received.map((request) => requestBody(request));
        assert.ok(sentBodies.length <= preview.maxRequests, `${sentBodies.length} requests, at most ${preview.maxRequests}`);
        const spentCeiling = totalCeilingUsd(sentBodies);
        assert.ok(spentCeiling <= preview.maxCostUsd, `ceiling ${spentCeiling}, at most ${preview.maxCostUsd}`);
      });
    }
  }
});

test('the ceiling holds for text outside basic Latin', async (t) => {
  const { deck, preview } = await chartsPreview();

  for (const filler of ['汉', '😀']) {
    await t.test(filler, async () => {
      const gateway = createSizingGateway(deck, filler);
      await planDeck(deck, gateway, defaultPlanSettings(deck));

      const sentBodies = gateway.sent.map((request) => request.body);
      assert.ok(sentBodies.length <= preview.maxRequests);
      assert.ok(totalCeilingUsd(sentBodies) <= preview.maxCostUsd);
    });
  }
});

test('a deck whose outline request would be too large is refused at preview', async () => {
  const deck = await readInputDeck('charts');
  const template = deck.units[0] as SourceUnit;
  const units: SourceUnit[] = Array.from({ length: 400 }, (_, index) => ({
    ...template,
    id: `unit_${index + 1}`,
    index,
    element_ids: [],
    text_context: 'a'.repeat(500),
    speaker_notes: 'b'.repeat(500),
  }));
  const largeDeck: Deck = { ...deck, units, elements: {} };

  await assert.rejects(previewPlanRun(largeDeck, defaultPlanSettings(largeDeck)), (error: unknown) => {
    assert.ok(error instanceof PlanError);
    assert.equal(error.code, 'too_large');
    assert.match(error.message, /the outline request for outline could be up to [\d,]+ tokens, and the limit is 100,000\./);
    assert.match(error.message, /Split the deck/);
    return true;
  });
});

test('an unpriced model is refused', async () => {
  const deck = await readInputDeck('charts');
  const settings = defaultPlanSettings(deck);
  const unpriced = { ...settings, narration: { ...settings.narration, model: 'claude-imaginary-1' } };

  await assert.rejects(previewPlanRun(deck, unpriced), (error: unknown) => {
    assert.ok(error instanceof GatewayError);
    assert.equal(error.code, 'unknown_model');
    return true;
  });
});

test('the preview refuses an unsafe deck', async () => {
  const deck = await readInputDeck('charts');
  const [firstUnit, ...otherUnits] = deck.units;
  assert.ok(firstUnit !== undefined);
  const unsafeDeck: Deck = { ...deck, units: [{ ...firstUnit, kind: 'slide"' }, ...otherUnits] };

  await assert.rejects(previewPlanRun(unsafeDeck, defaultPlanSettings(deck)), (error: unknown) => {
    assert.ok(error instanceof PlanError);
    assert.equal(error.code, 'invalid_deck');
    return true;
  });
});

test('formatPreview prints the fixed lines', async () => {
  const { deck, preview } = await chartsPreview();
  const elementCount = Object.keys(deck.elements).length;

  const lines = formatPreview(preview, '/tmp/charts-deck');

  assert.equal(lines[0], `Plan preview for ${deck.id} (${deck.units.length} slides, ${elementCount} elements). Nothing has been sent.`);
  const noteStart = lines.indexOf("Estimates count one token per 3 bytes; they are not Anthropic's count.");
  assert.ok(noteStart > 0);
  assert.deepStrictEqual(lines.slice(noteStart, noteStart + 4), [
    "Estimates count one token per 3 bytes; they are not Anthropic's count.",
    '"At most" counts one token per byte and every reply at full length. A run is stopped before it can cost more.',
    'Narration requests depend on the outline, so they are bounded, not listed.',
    `Prices: ${PRICE_TABLE.source}.`,
  ]);
  assert.equal(lines.at(-1), `Digest: ${preview.digest}`);
});
