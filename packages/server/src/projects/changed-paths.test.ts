import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PICTURE, sampleDeck, samplePlan, sampleScene } from '../testing/sample-documents.ts';
import { parseVideoPlan } from '../../../contracts/src/video-plan.ts';
import { changedPaths } from './changed-paths.ts';
import { documentText } from './document-text.ts';
import { prepareVersion } from './prepare-version.ts';
import type { PreparedVersion } from './prepare-version.ts';

function version(planJson: unknown | null, deckJson: unknown = sampleDeck()): PreparedVersion {
  const result = prepareVersion({ deckJson, planJson, files: [PICTURE] });
  assert.ok(result.status === 'ready');
  return result.prepared;
}

// What changed from the sample plan to the same plan with other values.
function changesWith(planChanges: Record<string, unknown>): string[] {
  return changedPaths(version(samplePlan()), version(samplePlan(planChanges)));
}

function scenesWith(id: string, changes: Record<string, unknown>): unknown[] {
  return ['s1', 's2', 's3'].map((sceneId) => sampleScene(sceneId, sceneId === id ? changes : {}));
}

test('version 1 and a version that changed nothing have an empty list', () => {
  assert.deepEqual(changedPaths(null, version(samplePlan())), []);
  assert.deepEqual(changesWith({}), []);
  assert.deepEqual(changedPaths(version(null), version(null)), []);
});

test('a new narration with a new duration lists both, and total_duration', () => {
  const scenes = scenesWith('s2', { narration: { text: 'Longer text.' }, duration: 6 });
  assert.deepEqual(changesWith({ revision: 1, scenes, total_duration: 14 }), ['/scenes/s2/duration', '/scenes/s2/narration', '/total_duration']);
});

test('the outline and the voice have places of their own', () => {
  assert.deepEqual(changesWith({ outline: 'Other', voice_id: 'ann' }), ['/outline', '/voice_id']);
});

test('a removed, added or moved scene is /scenes', () => {
  const [first, second, third] = scenesWith('', {});
  for (const scenes of [[first, third], [first, second, third, sampleScene('s4')], [second, first, third]]) {
    assert.deepEqual(changesWith({ scenes }), ['/scenes']);
  }
});

test('an unknown field is /plan, in the plan or in a scene', () => {
  assert.deepEqual(changesWith({ made_by: 'a newer writer' }), ['/plan']);
  assert.deepEqual(changesWith({ scenes: scenesWith('s1', { mood: 'calm' }) }), ['/plan']);
});

test('a plan that differs only in its revision or key order is still a change', () => {
  assert.deepEqual(changesWith({ revision: 1 }), ['/plan']);
  const reordered = Object.fromEntries(Object.entries(samplePlan()).reverse());
  assert.deepEqual(changedPaths(version(samplePlan()), version(reordered)), ['/plan']);
});

test('a plan that appears or disappears is /plan, and another deck is /deck', () => {
  assert.deepEqual(changedPaths(version(null), version(samplePlan())), ['/plan']);
  assert.deepEqual(changedPaths(version(samplePlan()), version(null)), ['/plan']);
  assert.deepEqual(changedPaths(version(samplePlan()), version(samplePlan(), sampleDeck({ revision: 1 }))), ['/deck']);
  const otherDeck = version(samplePlan({ deck_id: 'deck-2', outline: 'Other' }), sampleDeck({ id: 'deck-2' }));
  assert.deepEqual(changedPaths(version(samplePlan()), otherDeck), ['/deck', '/plan']);
});

// A plan that an earlier contract accepted and today's refuses.
function savedEarlier(planJson: unknown): { deckSha256: string; planText: string } {
  return { deckSha256: version(null).deckSha256, planText: documentText(planJson) };
}

test('an earlier plan that no longer fits the contract is still compared, place by place', () => {
  const withoutDuration = { id: 's2', source_unit_id: 'u1', narration: { text: 'About s2.' } };
  const before = savedEarlier(samplePlan({ total_duration: '12', scenes: [sampleScene('s1'), withoutDuration, sampleScene('s3')] }));
  assert.deepEqual(changedPaths(before, version(samplePlan())), ['/scenes/s2/duration', '/total_duration']);
  assert.deepEqual(changedPaths(savedEarlier(samplePlan({ schema_version: 'one' })), version(samplePlan())), ['/plan']);
});

test('an earlier plan whose scenes have another form changed in /scenes', () => {
  for (const scenes of [undefined, null, 'none', { s1: {} }, ['s1', 's2', 's3'], [null]]) {
    assert.deepEqual(changedPaths(savedEarlier(samplePlan({ scenes })), version(samplePlan())), ['/scenes'], JSON.stringify(scenes));
  }
});

test('a value that the contract fills in is no change', () => {
  const filledIn = parseVideoPlan(samplePlan({ outline: 'Other' }));
  assert.deepEqual(changedPaths(version(samplePlan()), version(filledIn)), ['/outline']);
});

test('a slash in a scene id does not look like another place', () => {
  const planWith = (duration: number) => version(samplePlan({ scenes: [sampleScene('a/b', { duration })] }));
  assert.deepEqual(changedPaths(planWith(1), planWith(2)), ['/scenes/a~1b/duration']);
});
