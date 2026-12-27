import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Brief } from '../../../packages/contracts/src/brief.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { findAffectedScenes, findPossiblyStale } from './affected-scenes.ts';
import { changedBrief, deckOf, planOf, sampleBrief, setFirstPoint } from './testing/sample-job.ts';
import { findOutdatedSlides, findTouchedElements } from './touched-elements.ts';
import { updateDeck } from './update-deck.ts';

const deckBefore = deckOf(sampleBrief());
const planBefore = await planOf(deckBefore);

function assess(newBrief: Brief, plan: VideoPlan = planBefore) {
  const update = updateDeck(deckBefore, deckOf(newBrief));
  assert.ok(update.status === 'updated');
  const facts = { factsBefore: sampleBrief().facts, factsAfter: newBrief.facts };
  const touched = findTouchedElements({ deckBefore, deckAfter: update.deck, ...facts });
  const affected = findAffectedScenes(plan, update.deck, touched);
  const rewrittenIds = new Set(affected.filter((scene) => scene.wordsAtRisk).map((scene) => scene.sceneId));
  const stale = findPossiblyStale({ plan, deck: update.deck, touched, ...facts, rewrittenIds });
  return { affected, stale, outdated: findOutdatedSlides(update.deck, touched) };
}

// The plan with other words, and perhaps other citations, in one scene.
function planWith(sceneId: string, text: string, evidenceRefs?: string[]): VideoPlan {
  const plan = structuredClone(planBefore);
  const scene = plan.scenes.find((candidate) => candidate.id === sceneId);
  assert.ok(scene !== undefined);
  scene.narration.text = text;
  scene.narration.evidence_refs = evidenceRefs ?? scene.narration.evidence_refs;
  return plan;
}

const newCount = changedBrief((brief) => {
  setFirstPoint(brief, 'All 324 checkout tests pass');
  Object.assign(brief.facts[0] ?? {}, { value: 324 });
});
const newChart = changedBrief((brief) => {
  brief.slides[2] = { kind: 'chart', heading: 'Lookup time', chart: { categories: ['Before', 'After'], values: [480, 80], unit: 'ms', fact_ids: ['f_latency'] } };
});

test('one changed point reaches its own scene, whose words get a proposal', () => {
  const { affected, stale } = assess(newCount, planWith('scn_02', 'Today 318 tests pass.'));
  assert.deepEqual(affected, [{ sceneId: 'scn_02', wordsAtRisk: true, proposedText: 'Today 324 tests pass.' }]);
  assert.deepEqual(stale, []);
});

test('words in which the change has no clear place get no proposal', () => {
  for (const text of ['Hundreds of tests pass.', '318 of 318 tests pass.']) {
    assert.deepEqual(assess(newCount, planWith('scn_02', text)).affected, [{ sceneId: 'scn_02', wordsAtRisk: true, proposedText: null }], text);
  }
});

test('a scene that neither cites the change nor repeats it keeps its words', () => {
  const citesTheOtherPoint = planWith('scn_02', 'Refunds are reviewed on Tuesday.', ['el_2_3:text:0']);
  assert.deepEqual(assess(newCount, citesTheOtherPoint).affected, [{ sceneId: 'scn_02', wordsAtRisk: false, proposedText: null }]);
  const repeatsIt = planWith('scn_02', 'All 318 pass; refunds come on Tuesday.', ['el_2_3:text:0']);
  assert.equal(assess(newCount, repeatsIt).affected[0]?.wordsAtRisk, true);
});

test('words that cite nothing are at risk, because nobody can tell what they rest on', () => {
  const { affected } = assess(newCount, planWith('scn_02', 'It looks good.', []));
  assert.deepEqual(affected, [{ sceneId: 'scn_02', wordsAtRisk: true, proposedText: null }]);
});

test('a silent scene has no words at risk', () => {
  assert.deepEqual(assess(newCount, planWith('scn_02', '', [])).affected, [{ sceneId: 'scn_02', wordsAtRisk: false, proposedText: null }]);
});

test('a chart swaps only the value that changed; code never gets a proposal', () => {
  const plan = planWith('scn_03', 'It fell from 480 to 95 ms.', ['el_3_2:chart_value:0']);
  assert.equal(assess(newChart, plan).affected[0]?.proposedText, 'It fell from 480 to 80 ms.');
  const newCode = changedBrief((brief) => (brief.slides[3] = { kind: 'code', heading: 'Retries', code: { text: 'retry(3)', fact_ids: ['f_code'] } }));
  assert.deepEqual(assess(newCode).affected, [{ sceneId: 'scn_04', wordsAtRisk: true, proposedText: null }]);
});

test('a slide that still shows the old value of its fact is an issue', () => {
  const onlyTheFact = changedBrief((brief) => Object.assign(brief.facts[0] ?? {}, { value: 324 }));
  const { outdated } = assess(onlyTheFact);
  assert.deepEqual(outdated.map((issue) => issue.code), ['slide_out_of_date']);
  assert.match(outdated[0]?.message ?? '', /^Slide 2, point 1 still says "318", but the fact behind it now says "324"/);
  assert.deepEqual(assess(newCount).outdated, []);
});

test('a reworded fact puts the words at risk although its slide stays the same', () => {
  const reworded = changedBrief((brief) => Object.assign(brief.facts[2] ?? {}, { statement: 'Refunds may be reviewed on Tuesday.' }));
  const { affected, stale } = assess(reworded);
  assert.deepEqual(affected, [{ sceneId: 'scn_02', wordsAtRisk: true, proposedText: null }]);
  assert.deepEqual(stale.map((entry) => entry.name), ['Slide 2, point 2']);
});

test('another source reaches no scene', () => {
  const resourced = changedBrief((brief) => Object.assign(brief.facts[0] ?? {}, { source: { kind: 'statement', by: 'Ben' } }));
  assert.deepEqual(assess(resourced), { affected: [], stale: [], outdated: [] });
});

test('the old wording in a scene that is not reached is listed, not changed', () => {
  const { affected, stale } = assess(newCount, planWith('scn_04', 'As the 318 tests show, a retry helps.'));
  assert.deepEqual(affected.map((scene) => scene.sceneId), ['scn_02']);
  assert.deepEqual(stale, [{ name: 'The narration of scn_04', text: 'As the 318 tests show, a retry helps.', reason: 'it still says "318"' }]);
});
