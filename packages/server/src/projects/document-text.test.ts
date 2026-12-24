import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { documentText, documentTextBytes, sha256Hex, withFactCheck, withoutFactCheck } from './document-text.ts';

const FIXTURE_DECK = new URL('../../../../apps/media-executor/fixtures/decks/basic-shapes.deck.json', import.meta.url);

// `fact_check` sits in the middle on purpose: its place among the keys must survive.
function samplePlan(): Record<string, unknown> {
  return {
    id: 'plan-1',
    fact_check: { passed: true, questions: [], checked_by: 'a newer writer' },
    scenes: [{ id: 's1', extra: 1 }],
    notes: ['a key the contract does not name'],
  };
}

test('the text of a deck is what decompose writes', async () => {
  const deck: unknown = JSON.parse(await readFile(FIXTURE_DECK, 'utf8'));
  assert.equal(documentText(deck), JSON.stringify(deck, null, 2) + '\n');
});

test('key order survives', () => {
  const bThenA = documentText(JSON.parse('{"b":1,"a":2}'));
  const aThenB = documentText(JSON.parse('{"a":2,"b":1}'));
  assert.equal(bThenA, '{\n  "b": 1,\n  "a": 2\n}\n');
  assert.notEqual(sha256Hex(bThenA), sha256Hex(aThenB));
});

test('the hash is the sha256 of the UTF-8 bytes, in lower-case hex', () => {
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(sha256Hex('é'), '4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c');
});

test('removing a fact check keeps the key in its place', () => {
  const plan = samplePlan();
  const stripped = withoutFactCheck(plan) as Record<string, unknown>;
  assert.deepEqual(Object.keys(stripped), Object.keys(plan));
  assert.equal(stripped.fact_check, null);
});

test('a plan with no fact_check key gains none', () => {
  const plan = { id: 'plan-1', scenes: [] };
  assert.equal(documentText(withoutFactCheck(plan)), documentText(plan));
});

test('putting a report back restores the original text exactly', () => {
  const plan = samplePlan();
  const restored = withFactCheck(withoutFactCheck(plan), plan.fact_check);
  assert.equal(documentText(restored), documentText(plan));
});

test('the input is not changed', () => {
  const plan = samplePlan();
  withoutFactCheck(plan);
  withFactCheck(plan, null);
  assert.deepEqual(plan, samplePlan());
});

test('a value that is not an object is returned as it is', () => {
  for (const value of [null, 'text', 3, ['fact_check']]) {
    assert.deepEqual(withoutFactCheck(value), value);
    assert.deepEqual(withFactCheck(value, {}), value);
  }
});

test('the size is measured without making the text', async () => {
  const deck: unknown = JSON.parse(await readFile(FIXTURE_DECK, 'utf8'));
  const awkward = { empty: {}, none: [], 'k"é': [[], {}, [1.5, -0, 1e21], { a: null, b: true }], text: 'é\n\u0000\ud800😀' };
  for (const value of [deck, samplePlan(), awkward, [], {}, null, 'é', 3]) {
    assert.equal(documentTextBytes(value, Infinity), Buffer.byteLength(documentText(value)));
  }
});

test('measuring stops soon after the limit', () => {
  const measured = documentTextBytes([['a'.repeat(60), 'b'.repeat(60)], new Array(1_000).fill(1)], 100);
  assert.ok(measured > 100 && measured < 200, String(measured));
});
