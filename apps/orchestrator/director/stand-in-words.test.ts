import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FIXTURE_DECK_NAMES } from '../../media-executor/src/testing/fixture-decks.ts';
import { checkPlan } from './fact-check.ts';
import { createFreeStandInGateway } from './free-stand-in.ts';
import { planDeck } from './plan-deck.ts';
import { defaultPlanSettings } from './plan-settings.ts';
import { withSomethingToSay } from './stand-in-words.ts';
import { readInputDeck } from './testing/reference-runs.ts';

test('every fixture deck gets at least one narrated scene, and no unsupported claim', async () => {
  for (const deckName of FIXTURE_DECK_NAMES) {
    const deck = await readInputDeck(deckName);
    const settings = await withSomethingToSay(deck, defaultPlanSettings(deck));
    const plan = await planDeck(deck, createFreeStandInGateway(), settings);
    const narrated = plan.scenes.filter((scene) => scene.narration.text !== '');
    assert.ok(narrated.length > 0, deckName);
    assert.ok(narrated.every((scene) => scene.narration.evidence_refs.length > 0), deckName);
    assert.deepEqual(checkPlan(plan).unsupported_claims, [], deckName);
  }
});

test('a deck that already has something to say keeps its settings', async () => {
  const deck = await readInputDeck('charts');
  const settings = defaultPlanSettings(deck);
  assert.equal(await withSomethingToSay(deck, settings), settings);
});

test('a deck with no text at all stays silent', async () => {
  const deck = await readInputDeck('groups-and-pictures');
  const pictures = Object.entries(deck.elements).filter(([, element]) => element.kind === 'image');
  const settings = defaultPlanSettings(deck);
  assert.equal(await withSomethingToSay({ ...deck, elements: Object.fromEntries(pictures) }, settings), settings);
});
