import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareWithDraft, draftScenes } from './draft-comparison.ts';

type SceneText = [id: string, text: string];

function planOf(scenes: SceneText[]) {
  return { scenes: scenes.map(([id, text]) => ({ id, narration: { text } })) };
}

function compare(draft: SceneText[], final: SceneText[]) {
  return compareWithDraft(draftScenes(planOf(draft)), planOf(final));
}

const DRAFT: SceneText[] = [
  ['a', 'One is here. Two is here! Three is here?'],
  ['b', 'Four is here.'],
];

test('an untouched draft is kept whole, whatever its spacing', () => {
  const expected = { draft_sentences: 4, kept_sentences: 4, rewritten_sentences: 0, removed_sentences: 0, added_sentences: 0, share_kept: 1, scenes: 2, scenes_touched: 0 };
  assert.deepEqual(compare(DRAFT, DRAFT), expected);
  assert.deepEqual(compare(DRAFT, [['a', '  One  is here.\nTwo is here! Three is here? '], ['b', 'Four is\there.']]), expected);
});

test('a letter with an accent is the same letter however it is stored', () => {
  assert.equal(compare([['a', 'Caf\u00e9 is open.']], [['a', 'Cafe\u0301 is open.']]).kept_sentences, 1);
});

test('in each scene a new sentence rewrites a missing one; what is left over is removed or added', () => {
  const rewritten = compare(DRAFT, [['a', 'One is here. Two is there! Three is here?'], ['b', 'Four is here.']]);
  assert.deepEqual(rewritten, { draft_sentences: 4, kept_sentences: 3, rewritten_sentences: 1, removed_sentences: 0, added_sentences: 0, share_kept: 0.75, scenes: 2, scenes_touched: 1 });

  // Scene a loses two and gets one new; scene b gets one more.
  const mixed = compare(DRAFT, [['a', 'One is here. New.'], ['b', 'Four is here. Five.']]);
  assert.deepEqual(mixed, { draft_sentences: 4, kept_sentences: 2, rewritten_sentences: 1, removed_sentences: 1, added_sentences: 1, share_kept: 0.5, scenes: 2, scenes_touched: 2 });
});

test('a repeated sentence counts as often as it is there, and order does not count', () => {
  const result = compare([['a', 'Yes. Yes. No.']], [['a', 'No. Yes.']]);
  assert.deepEqual([result.kept_sentences, result.removed_sentences, result.added_sentences], [2, 1, 0]);
});

test('a sentence is looked for in its own scene only', () => {
  const swapped = compare([['a', 'One.'], ['b', 'Two.']], [['a', 'Two.'], ['b', 'One.']]);
  assert.deepEqual([swapped.kept_sentences, swapped.rewritten_sentences], [0, 2]);
});

test('a scene that is gone and a scene that is new are both touched', () => {
  const result = compare([['a', 'One.'], ['b', 'Two.']], [['a', 'One.'], ['c', 'Three. Four.']]);
  assert.deepEqual(result, { draft_sentences: 2, kept_sentences: 1, rewritten_sentences: 0, removed_sentences: 1, added_sentences: 2, share_kept: 0.5, scenes: 3, scenes_touched: 2 });
});

test('a draft without a sentence has no share', () => {
  assert.deepEqual(compare([['a', ' ']], [['a', 'One.']]), {
    draft_sentences: 0, kept_sentences: 0, rewritten_sentences: 0, removed_sentences: 0, added_sentences: 1, scenes: 1, scenes_touched: 1,
  });
});

test('scene ids that are names of built-in properties are ordinary ids', () => {
  assert.equal(compare([['__proto__', 'One.'], ['constructor', 'Two.']], [['__proto__', 'One.'], ['constructor', 'Two.']]).kept_sentences, 2);
});

test('the fingerprints hold none of the words', () => {
  const [scene] = draftScenes(planOf([['a', 'Secret words. More secrets.']]));
  assert.equal(scene?.fingerprints.length, 2);
  assert.ok(scene.fingerprints.every((fingerprint) => /^[0-9a-f]{16}$/.test(fingerprint)));
});
