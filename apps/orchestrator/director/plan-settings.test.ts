import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { DEFAULT_STAGE_MODELS, defaultPlanSettings } from './plan-settings.ts';

test('DEFAULT_STAGE_MODELS cannot be changed', () => {
  assert.ok(Object.isFrozen(DEFAULT_STAGE_MODELS));
  assert.ok(Object.isFrozen(DEFAULT_STAGE_MODELS.annotate));
  assert.ok(Object.isFrozen(DEFAULT_STAGE_MODELS.outline));
  assert.ok(Object.isFrozen(DEFAULT_STAGE_MODELS.narration));
  // Modules run in strict mode, where writing to a frozen object throws.
  assert.throws(() => {
    (DEFAULT_STAGE_MODELS.annotate as { maxTokens: number }).maxTokens = 1;
  }, TypeError);
  assert.equal(DEFAULT_STAGE_MODELS.annotate.maxTokens, 256);
});

test('defaultPlanSettings returns settings a caller may change', () => {
  const deck = { id: 'deck_1' } as Deck;
  const settings = defaultPlanSettings(deck);
  settings.annotate.maxTokens = 1;
  assert.equal(settings.jobId, 'deck_1');
  assert.equal(settings.narrationConcurrency, 4);
  assert.equal(DEFAULT_STAGE_MODELS.annotate.maxTokens, 256);
});
