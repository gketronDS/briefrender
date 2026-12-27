// What the page says when something else changed the plan during a voice run.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changesInPlan, otherWordsLines } from './page/plan-changes.ts';

const plan = (fingerprint: string, scenes: Record<string, string>) => ({ fingerprint, scenes: Object.entries(scenes).map(([id, narration]) => ({ id, narration })) });
const before = plan('f1', { a: 'one', b: 'two', c: 'three' });

test('the same plan has no changes', () => {
  assert.deepEqual(changesInPlan(before, before), []);
});

test('other words are named by the number the scene has now', () => {
  assert.deepEqual(changesInPlan(before, plan('f2', { a: 'one', b: 'other', c: 'three' })), ['Scene 2 has other words now.']);
  assert.deepEqual(changesInPlan(before, plan('f2', { b: 'two', c: 'other' })), ['The earlier scene 1 is gone.', 'Scene 2 has other words now.']);
});

test('a scene that is gone, new or moved is said, and never "the same"', () => {
  assert.deepEqual(changesInPlan(before, plan('f2', { b: 'two', c: 'three' })), ['The earlier scene 1 is gone.']);
  assert.deepEqual(changesInPlan(before, plan('f2', { a: 'one', x: 'new', b: 'two', c: 'three' })), ['Scene 2 is new.']);
  assert.deepEqual(changesInPlan(before, plan('f2', { b: 'two', a: 'one', c: 'three' })), ['The scenes are in another order now.']);
});

test('a change of something else leaves scenes and words the same', () => {
  assert.deepEqual(changesInPlan(before, { ...before, fingerprint: 'f2' }), ['The scenes and their words are the same.']);
});

test('names each scene whose other words a save would replace, and says where to compare', () => {
  assert.deepEqual(otherWordsLines(['Scene 3']), [
    'Scene 3 has other words in the plan than the ones you started from.',
    'Saving replaces them with yours. To compare, select the scene and open Narration.',
  ]);
});
