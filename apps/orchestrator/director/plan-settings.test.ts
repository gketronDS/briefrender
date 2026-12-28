import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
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
  const deck = parseDeck({ id: 'deck_1', source: {}, units: [], elements: {} });
  const settings = defaultPlanSettings(deck);
  settings.annotate.maxTokens = 1;
  assert.equal(settings.jobId, 'deck_1');
  assert.equal(settings.narrationConcurrency, 4);
  assert.equal(DEFAULT_STAGE_MODELS.annotate.maxTokens, 256);
});

test('the elements that cite a fact are in the settings; without any, the field is not there at all', () => {
  const element = (id: string, more: object) => ({ id, kind: 'text', bbox: { x: 0, y: 0, w: 1, h: 1 }, content_hash: '', ...more });
  const facts = [{ id: 'f1', statement: 's', source: { kind: 'statement', by: 'x' } }];
  const elements = { a: element('a', {}), b: element('b', { fact_ids: ['f1'] }), c: element('c', { fact_ids: ['f2'] }) };
  const deck = { id: 'deck_1', source: { facts }, units: [], elements };
  assert.deepEqual(defaultPlanSettings(parseDeck(deck)).factBackedElementIds, ['b']);
  assert.ok(!('factBackedElementIds' in defaultPlanSettings(parseDeck({ ...deck, elements: { a: elements.a } }))));
});

test('an element marked citable is listed too, once, however it is marked', () => {
  const element = (id: string, more: object) => ({ id, kind: 'text', bbox: { x: 0, y: 0, w: 1, h: 1 }, content_hash: '', ...more });
  const facts = [{ id: 'f1', statement: 's', source: { kind: 'statement', by: 'x' } }];
  const elements = { a: element('a', { citable: true }), b: element('b', { citable: true, fact_ids: ['f1'] }), c: element('c', {}) };
  const deck = parseDeck({ id: 'deck_1', source: { facts }, units: [], elements });
  assert.deepEqual(defaultPlanSettings(deck).factBackedElementIds, ['b', 'a']);
});
