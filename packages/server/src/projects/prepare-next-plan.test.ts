import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PICTURE, nested, sampleDeck, samplePlan } from '../testing/sample-documents.ts';
import { prepareNextPlan, prepareVersion } from './prepare-version.ts';
import type { PreparedVersion } from './prepare-version.ts';

function savedVersion(): PreparedVersion {
  const result = prepareVersion({ deckJson: sampleDeck(), planJson: samplePlan(), files: [PICTURE] });
  assert.ok(result.status === 'ready');
  return result.prepared;
}

function refusal(planJson: unknown): string {
  const result = prepareNextPlan(savedVersion(), planJson);
  return result.status === 'refused' ? result.refusal.code : 'ready';
}

test('a new plan is prepared beside the saved deck, without its files', () => {
  const saved = savedVersion();
  const planJson = samplePlan({ revision: 1, fact_check: { passed: true } });
  const whole = prepareVersion({ deckJson: sampleDeck(), planJson, files: [PICTURE] });
  assert.ok(whole.status === 'ready');
  assert.deepEqual(prepareNextPlan(saved, planJson), { status: 'ready', prepared: { ...whole.prepared, files: [] } });
});

test('a new plan is checked like any other', () => {
  assert.equal(refusal(samplePlan({ deck_id: 'deck-2' })), 'plan_for_other_deck');
  assert.equal(refusal(samplePlan({ extra: nested(300) })), 'invalid_document');
  assert.equal(refusal(samplePlan({ revision: 2 ** 31 })), 'invalid_document');
  assert.equal(refusal(null), 'invalid_document');
});
