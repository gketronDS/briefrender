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

// ── Old values must not stay without a word ──────────────────────────────────

test('a slide that changes other words but keeps the old value is an issue; one that shows both values is not', () => {
  const withPoint = (text: string) => changedBrief((brief) => {
    setFirstPoint(brief, text);
    Object.assign(brief.facts[0] ?? {}, { value: 324 });
  });
  assert.deepEqual(assess(withPoint('All 318 payment tests pass')).outdated.map((issue) => issue.code), ['slide_out_of_date']);
  assert.deepEqual(assess(withPoint('324 tests pass, up from 318')).outdated, []);
});

test('a fact that got a new id is still compared with the slide', () => {
  const renamed = changedBrief((brief) => {
    Object.assign(brief.facts[0] ?? {}, { id: 'f_tests_v2', value: 324 });
    const slide = brief.slides[1];
    if (slide?.kind === 'points') Object.assign(slide.points[0] ?? {}, { fact_ids: ['f_tests_v2'] });
  });
  assert.deepEqual(assess(renamed).outdated.map((issue) => issue.code), ['slide_out_of_date']);
});

test('other facts behind the same words put the words at risk', () => {
  const recited = changedBrief((brief) => {
    const slide = brief.slides[1];
    if (slide?.kind === 'points') Object.assign(slide.points[0] ?? {}, { fact_ids: ['f_review'] });
  });
  const { affected, stale } = assess(recited);
  assert.deepEqual(affected, [{ sceneId: 'scn_02', wordsAtRisk: true, proposedText: null }]);
  assert.equal(stale[0]?.reason, 'it has other facts behind it now, but its words did not change');
});

test('the old value is found in any scene, however the slide was reworded or the number is written', () => {
  const reworded = changedBrief((brief) => {
    setFirstPoint(brief, 'On main, 324 checks now succeed');
    Object.assign(brief.facts[0] ?? {}, { value: 324 });
  });
  assert.deepEqual(assess(reworded, planWith('scn_01', 'This week 318 tests pass.')).stale.map((entry) => entry.name), ['The narration of scn_01']);
  assert.deepEqual(assess(newChart, planWith('scn_01', 'Lookup now takes 95ms.')).stale.map((entry) => entry.name), ['The narration of scn_01']);
});

test('a scene that cites the changed point of another slide is reached', () => {
  const { affected } = assess(newCount, planWith('scn_01', 'Hundreds of tests pass.', ['el_2_2:text:0']));
  assert.deepEqual(affected.map(({ sceneId, wordsAtRisk }) => [sceneId, wordsAtRisk]), [['scn_01', true], ['scn_02', true]]);
});

test('there is no proposal when the old number would stay in another sentence', () => {
  const reworded = changedBrief((brief) => setFirstPoint(brief, 'All 324 checkout tests now pass'));
  const plan = planWith('scn_02', 'All 318 checkout tests pass. Those 318 took a week.');
  assert.equal(assess(reworded, plan).affected[0]?.proposedText, null);
});

// Slide 2, point 1 and its fact, changed together.
function reviewBrief(statement: string, text: string, value?: string | number): (brief: Brief) => void {
  return (brief) => {
    setFirstPoint(brief, text);
    Object.assign(brief.facts[0] ?? {}, { statement, value });
  };
}

function staleScene1(change: { before: (brief: Brief) => void; after: (brief: Brief) => void }, narration: string): string[] {
  const [briefBefore, briefAfter] = [changedBrief(change.before), changedBrief(change.after)];
  const update = updateDeck(deckOf(briefBefore), deckOf(briefAfter));
  assert.ok(update.status === 'updated');
  const facts = { factsBefore: briefBefore.facts, factsAfter: briefAfter.facts };
  const touched = findTouchedElements({ deckBefore: deckOf(briefBefore), deckAfter: update.deck, ...facts });
  const plan = planWith('scn_01', narration, []);
  const stale = findPossiblyStale({ plan, deck: update.deck, touched, ...facts, rewrittenIds: new Set(['scn_02']) });
  return stale.filter((entry) => entry.name.includes('scn_01')).map((entry) => entry.reason);
}

test('old wording is found in another scene also when it is short, reworded or still said elsewhere', () => {
  const short = { before: reviewBrief('Refunds launch.', 'Refunds launch in May', 'May'), after: reviewBrief('Refunds launch.', 'Refunds launch in June', 'June') };
  assert.deepEqual(staleScene1(short, 'We launch refunds in May.'), ['it still says "May"']);
  const reworded = { before: reviewBrief('Review is on Tuesday.', 'Review: Tuesday'), after: reviewBrief('Review is on Friday.', 'Friday is the day') };
  assert.deepEqual(staleScene1(reworded, 'Refunds get reviewed on Tuesday.'), ['it still says "Tuesday"']);
  const upFrom = { before: reviewBrief('318 pass.', '318 pass', 318), after: reviewBrief('324 pass, up from 318.', '324 pass, up from 318', 324) };
  assert.deepEqual(staleScene1(upFrom, 'This week 318 tests pass.'), ['it still says "318"']);
});

test('a number that stands only in the source is searched too', () => {
  const withPassed = (passed: number) => (brief: Brief) => {
    Object.assign(brief.facts[0] ?? {}, { value: undefined, source: { kind: 'test_run', command: 'npm test', passed, failed: 0, commit: 'abcdef1' } });
  };
  assert.deepEqual(staleScene1({ before: withPassed(318), after: withPassed(324) }, 'This week 318 tests pass.'), ['it still says "318"']);
});

test('when two facts exchange their values, the corrected slides are not listed', () => {
  const values = (first: number, second: number) => changedBrief((brief) => {
    Object.assign(brief.facts[0] ?? {}, { value: first });
    Object.assign(brief.facts[2] ?? {}, { value: second });
    brief.slides[1] = { kind: 'points', heading: 'Counts', points: [{ text: `${first} tests`, fact_ids: ['f_tests'] }, { text: `${second} refunds`, fact_ids: ['f_review'] }] };
  });
  const [old, corrected] = [values(10, 20), values(20, 10)];
  const update = updateDeck(deckOf(old), deckOf(corrected));
  assert.ok(update.status === 'updated');
  const facts = { factsBefore: old.facts, factsAfter: corrected.facts };
  const touched = findTouchedElements({ deckBefore: deckOf(old), deckAfter: update.deck, ...facts });
  assert.deepEqual(findPossiblyStale({ plan: planBefore, deck: update.deck, touched, ...facts, rewrittenIds: new Set(['scn_02']) }), []);
});
