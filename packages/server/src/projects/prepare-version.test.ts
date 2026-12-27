import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PICTURE, nested, sampleDeck, samplePlan, sampleScene } from '../testing/sample-documents.ts';
import { documentText, sha256Hex } from './document-text.ts';
import { MAX_DOCUMENT_BYTES, MAX_FILES, MAX_FILE_BYTES, prepareVersion } from './prepare-version.ts';
import type { PreparedVersion, VersionInput } from './prepare-version.ts';

function ready(changes: Partial<VersionInput> = {}): PreparedVersion {
  const result = prepareVersion({ deckJson: sampleDeck(), planJson: samplePlan(), files: [PICTURE], ...changes });
  assert.ok(result.status === 'ready', JSON.stringify(result));
  return result.prepared;
}

function refusal(changes: Partial<VersionInput>): string {
  const result = prepareVersion({ deckJson: sampleDeck(), planJson: samplePlan(), files: [PICTURE], ...changes });
  return result.status === 'refused' ? `${result.refusal.code}: ${result.refusal.message}` : 'ready';
}

test('a deck and its plan are ready', () => {
  const unusedFile = { ...PICTURE, path: 'assets/unused.png' };
  const prepared = ready({ planJson: samplePlan({ revision: 4, fact_check: { passed: true } }), files: [unusedFile, PICTURE] });
  assert.equal(prepared.deckText, documentText(sampleDeck()));
  assert.equal(prepared.planText, documentText(samplePlan({ revision: 4, fact_check: null })));
  assert.equal(prepared.deckSha256, sha256Hex(prepared.deckText));
  assert.equal(prepared.planSha256, sha256Hex(prepared.planText));
  assert.deepEqual([prepared.deckId, prepared.planRevision, prepared.files], ['deck-1', 4, [PICTURE]]);
});

test('a deck with no plan is ready', () => {
  const { planText, planSha256, planRevision } = ready({ planJson: null });
  assert.deepEqual([planText, planSha256, planRevision], [null, null, null]);
});

test('only the fact check differs: the hashes are equal', () => {
  assert.equal(ready().planSha256, ready({ planJson: samplePlan({ fact_check: { passed: false } }) }).planSha256);
});

test('a plan for another deck, a wrong shape and a missing file are refused', () => {
  assert.match(refusal({ planJson: samplePlan({ deck_id: 'deck-2' }) }), /^plan_for_other_deck: .*"deck-2".*"deck-1"/);
  assert.match(refusal({ deckJson: sampleDeck({ units: [{ id: 7 }] }) }), /^invalid_document: deck\.json .*"units\.0\.id"/);
  assert.match(refusal({ planJson: samplePlan({ schema_version: 'x' }) }), /^invalid_document: plan\.json .*"schema_version"/);
  assert.match(refusal({ files: [] }), /^file_missing: /);
});

test('a document that is not an object is refused in words that say so', () => {
  for (const deckJson of [null, [], 'deck', 3]) {
    assert.equal(refusal({ deckJson }), 'invalid_document: deck.json does not hold a JSON object, so it cannot be saved.');
  }
  assert.equal(refusal({ planJson: [] }), 'invalid_document: plan.json does not hold a JSON object, so it cannot be saved.');
});

test('hostile text is one plain sentence', () => {
  assert.match(refusal({ deckJson: sampleDeck({ extra: nested(10_000) }) }), /^invalid_document: deck\.json is nested more than 200 levels deep/);
  assert.match(refusal({ planJson: samplePlan({ extra: nested(10_000) }) }), /^invalid_document: plan\.json is nested/);
  assert.match(refusal({ planJson: samplePlan({ scenes: [sampleScene('s\0')] }) }), /^invalid_document: plan\.json has the id "s\\u0000"/);
  assert.match(refusal({ deckJson: sampleDeck({ id: 'd\0' }), planJson: null }), /^invalid_document: deck\.json has the id/);
});

// Each number is written on a line of its own, 195 levels deep, so the text would be about 590 MB:
// more than a string in Node can hold.
test('a small document whose text would be huge is refused', () => {
  const numbers = nested(194);
  let innermost = numbers;
  while (innermost.length > 0) {
    innermost = innermost[0] as unknown[];
  }
  innermost.push(new Array(1_500_000).fill(1));
  assert.match(refusal({ deckJson: sampleDeck({ extra: numbers }) }), /^too_large: deck\.json would be larger than 50 MB when saved, so it cannot be saved\.$/);
});

test('each limit just over is refused', () => {
  assert.match(refusal({ deckJson: sampleDeck({ extra: 'x'.repeat(MAX_DOCUMENT_BYTES) }) }), /^too_large: deck\.json/);
  assert.match(refusal({ files: [{ ...PICTURE, sizeBytes: MAX_FILE_BYTES + 1 }] }), /^too_large: The file/);
  const units = Array.from({ length: MAX_FILES + 1 }, (_, index) => (
    { id: `u${index}`, index, kind: 'slide', background: { sha256: PICTURE.sha256, media_type: 'image/png', path: `assets/${index}.png` } }));
  assert.match(refusal({ deckJson: sampleDeck({ units }) }), /^too_many_files: .* 2001 files/);
  assert.match(refusal({ planJson: samplePlan({ revision: 2 ** 31 }) }), /^invalid_document: .*revision 2147483648/);
  assert.match(refusal({ planJson: samplePlan({ revision: -1 }) }), /^invalid_document: /);
});
