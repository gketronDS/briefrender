import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Brief } from '../../../packages/contracts/src/brief.ts';
import type { Scene, VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { sceneDurations } from '../director/assemble.ts';
import { checkPlan } from '../director/fact-check.ts';
import { findAffectedScenes } from './affected-scenes.ts';
import { changedBrief, deckOf, planOf, sampleBrief, setFirstPoint } from './testing/sample-job.ts';
import { findTouchedElements } from './touched-elements.ts';
import { updateDeck } from './update-deck.ts';
import { updatePlan } from './update-plan.ts';

const deckBefore = deckOf(sampleBrief());
const planBefore = await planOf(deckBefore);
const newCount = changedBrief((brief) => setFirstPoint(brief, 'All 324 checkout tests pass'));

async function update(newBrief: Brief, plan: VideoPlan = planBefore, words: Record<string, string> = {}) {
  const deckUpdate = updateDeck(deckBefore, deckOf(newBrief));
  assert.ok(deckUpdate.status === 'updated');
  const { deck: deckAfter, changes } = deckUpdate;
  const touched = findTouchedElements({ deckBefore, deckAfter, factsBefore: sampleBrief().facts, factsAfter: newBrief.facts });
  const affected = findAffectedScenes(plan, deckAfter, touched);
  const result = await updatePlan({ plan, deckBefore, deckAfter, changes, touched, affected, words: new Map(Object.entries(words)) });
  return { result, deckAfter };
}

async function updatedPlan(...input: Parameters<typeof update>) {
  const { result, deckAfter } = await update(...input);
  assert.ok(result.status === 'updated', JSON.stringify(result));
  return { plan: result.edited.plan, keptTimingIds: result.keptTimingIds, deckAfter };
}

function sceneOf(plan: VideoPlan, id: string): Scene {
  const scene = plan.scenes.find((candidate) => candidate.id === id);
  assert.ok(scene !== undefined);
  return scene;
}

test('one scene changes; the plan keeps its id and every other scene', async () => {
  const { plan, deckAfter } = await updatedPlan(newCount);
  assert.equal(plan.id, planBefore.id);
  assert.equal(plan.deck_id, deckAfter.id);
  assert.equal(plan.revision, planBefore.revision + 1);
  assert.match(sceneOf(plan, 'scn_02').narration.text, /All 324 checkout tests pass/);
  for (const id of ['scn_01', 'scn_03', 'scn_04']) {
    assert.deepEqual(sceneOf(plan, id), sceneOf(planBefore, id));
  }
});

test('without changes by hand the result is the plan the planner makes of the new deck', async () => {
  const { plan, deckAfter } = await updatedPlan(newCount);
  const planned = await planOf(deckAfter);
  assert.deepEqual(plan.scenes, planned.scenes);
  assert.deepEqual(plan.elements, planned.elements);
  assert.equal(plan.total_duration, planned.total_duration);
});

test('a scene without a proposal needs words, and takes the words a person wrote', async () => {
  const plan = structuredClone(planBefore);
  sceneOf(plan, 'scn_02').narration.text = 'Hundreds of tests pass.';
  assert.deepEqual((await update(newCount, plan)).result, { status: 'needs_words', sceneIds: ['scn_02'] });

  const text = 'Three hundred and twenty-four tests pass, which is six more than a week ago.';
  const scene = sceneOf((await updatedPlan(newCount, plan, { scn_02: text })).plan, 'scn_02');
  assert.equal(scene.narration.text, text);
  // The same words count as "still true".
  const kept = await updatedPlan(newCount, plan, { scn_02: 'Hundreds of tests pass.' });
  assert.equal(sceneOf(kept.plan, 'scn_02').narration.text, 'Hundreds of tests pass.');
  assert.equal(kept.plan.revision, 1);
});

test('words for a scene that is not reached, and blank words, are refused', async () => {
  for (const [words, code] of [[{ scn_04: 'Other words.' }, 'not_affected'], [{ scn_99: 'No such scene.' }, 'not_affected'], [{ scn_02: '  ' }, 'words_blank']] as const) {
    const { result } = await update(newCount, planBefore, words);
    assert.ok(result.status === 'refused');
    assert.deepEqual(result.issues.map((issue) => issue.code), [code]);
  }
});

test('a length and camera moves that a person chose stay; the planner\'s own are made again', async () => {
  const words = { scn_02: 'All 324 checkout tests pass on the merged code, and the refunds are going to be reviewed by the whole team on Tuesday afternoon.' };
  const byPlanner = await updatedPlan(newCount, planBefore, words);
  const wordCount = words.scn_02.split(' ').length;
  assert.equal(sceneOf(byPlanner.plan, 'scn_02').duration, sceneDurations([wordCount])[0]);
  assert.deepEqual(byPlanner.keptTimingIds, []);

  const plan = structuredClone(planBefore);
  Object.assign(sceneOf(plan, 'scn_02'), { duration: 12, focus_order: [] });
  const byHand = await updatedPlan(newCount, plan, words);
  const { duration, focus_order } = sceneOf(byHand.plan, 'scn_02');
  assert.deepEqual({ duration, focus_order }, { duration: 12, focus_order: [] });
  assert.deepEqual(byHand.keptTimingIds, ['scn_02']);
});

test('a citation of a sentence that is gone becomes a citation of the whole new text', async () => {
  const twoSentences = changedBrief((brief) => setFirstPoint(brief, 'All tests pass. There are 318 of them.'));
  const deck = deckOf(twoSentences);
  const plan = await planOf(deck);
  const scene = sceneOf(plan, 'scn_02');
  scene.narration.evidence_refs = ['el_2_2:text:1', 'el_2_3:text:0'];
  const deckUpdate = updateDeck(deck, deckOf(newCount));
  assert.ok(deckUpdate.status === 'updated');
  const { deck: deckAfter, changes } = deckUpdate;
  const touched = findTouchedElements({ deckBefore: deck, deckAfter, factsBefore: [], factsAfter: [] });
  const affected = findAffectedScenes(plan, deckAfter, touched);
  const result = await updatePlan({ plan, deckBefore: deck, deckAfter, changes, touched, affected, words: new Map([['scn_02', 'All 324 tests pass.']]) });
  assert.ok(result.status === 'updated', JSON.stringify(result));
  assert.deepEqual(sceneOf(result.edited.plan, 'scn_02').narration.evidence_refs, ['el_2_2:text:0', 'el_2_3:text:0']);
});

test('a chart loses the summary of its old numbers, and a finished fact check is cleared', async () => {
  const plan = structuredClone(planBefore);
  plan.fact_check = checkPlan(plan);
  Object.assign(plan.elements.el_3_2 ?? {}, { analysis: { summary: 'It fell to 95.' } });
  const newChart = changedBrief((brief) => {
    brief.slides[2] = { kind: 'chart', heading: 'Lookup time', chart: { categories: ['Before', 'After'], values: [480, 80], unit: 'ms', fact_ids: ['f_latency'] } };
  });
  const { plan: after } = await updatedPlan(newChart, plan, { scn_03: 'It is faster now.' });
  assert.equal(after.elements.el_3_2?.analysis, null);
  assert.ok(after.elements.el_3_2?.evidence.some((span) => span.text === '80'));
  assert.equal(after.fact_check, null);
});

test('a heading that nobody mentions changes the slide and no words', async () => {
  const newHeading = changedBrief((brief) => Object.assign(brief.slides[3] ?? {}, { heading: 'How it retries' }));
  const { plan, deckAfter } = await updatedPlan(newHeading);
  assert.deepEqual(plan.scenes, planBefore.scenes);
  assert.equal(plan.deck_id, deckAfter.id);
  assert.equal(plan.revision, 1);
});
