import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import type { NarratedScene } from './narrate.ts';
import { annotateFacts, assembleFacts, checkedStepFacts, narrateFacts, outlineFacts } from './step-facts.ts';
import { readReferenceRun } from './testing/reference-runs.ts';

function element(id: string, changes: Record<string, unknown> = {}) {
  return { id, kind: 'text', bbox: { x: 0, y: 0, w: 1, h: 1 }, content_hash: 'x', ...changes };
}

const SPAN = { id: 'span', kind: 'text', text: 'Words' };

// Three units: el_1 and el_2 can be featured, el_3 scores too low, el_4 has no score, and
// el_5 scores high but is on no unit, so no scene can show it.
function smallDeck(): Deck {
  return parseDeck({
    id: 'deck',
    source: {},
    units: [
      { id: 'unit_1', index: 0, kind: 'slide', element_ids: ['el_1', 'el_2'] },
      { id: 'unit_2', index: 1, kind: 'slide', element_ids: ['el_3', 'el_4', 'not_in_the_deck'] },
      { id: 'unit_3', index: 2, kind: 'slide' },
    ],
    elements: {
      el_1: element('el_1', { featurability: 0.9, evidence: [SPAN] }),
      el_2: element('el_2', { featurability: 0.45, analysis: { summary: 'Words' } }),
      el_3: element('el_3', { featurability: 0.1, evidence: [SPAN] }),
      el_4: element('el_4'),
      el_5: element('el_5', { featurability: 0.9 }),
    },
  });
}

test('annotate: how much there is, what was annotated, and what can be featured', () => {
  assert.deepEqual(annotateFacts(smallDeck()), {
    units: 3,
    elements: 5,
    annotated_elements: 3,
    featurable_elements: 2,
  });
});

test('outline: the scenes that came out of the rules, and how many the model asked for', () => {
  const reply = {
    outline: 'Words',
    scenes: Array.from({ length: 4 }, () => ({ unit_ids: [], featured_element_ids: [], summary: '' })),
    // The rules may use a unit the model dropped, so the reply alone does not say what was dropped.
    dropped_unit_ids: ['unit_1', 'unit_3', 'not_in_the_deck'],
  };
  const groups = [
    { unitIds: ['unit_1'], featuredElementIds: ['el_1', 'el_2'] },
    { unitIds: ['unit_2'], featuredElementIds: ['el_1'] },
  ];
  assert.deepEqual(outlineFacts(smallDeck(), reply, groups), {
    scenes: 2,
    dropped_units: 1,
    featured_elements: 2,
    requested_scenes: 4,
  });
});

test('narrate: words, cited spans, and which scenes needed a second request', () => {
  const narrations: NarratedScene[] = [
    { text: 'One  two\nthree', evidenceRefs: ['a', 'b'], note: null, retried: false },
    { text: 'Four', evidenceRefs: ['b'], note: null, retried: true },
    { text: '', evidenceRefs: [], note: 'cited unknown ids', retried: true },
  ];
  assert.deepEqual(narrateFacts(narrations), {
    scenes: 3,
    words: 4,
    cited_evidence_spans: 2,
    retried_scenes: 2,
    scenes_with_dropped_citations: 1,
  });
});

test('assemble: scenes, length and notes of the plan', async () => {
  const run = await readReferenceRun('charts', 'standard');
  const plan = structuredClone(run.video_plan) as Parameters<typeof assembleFacts>[0];
  assert.deepEqual(assembleFacts(plan), {
    scenes: plan.scenes.length,
    total_duration_seconds: plan.total_duration,
    notes: 0,
  });
  assert.equal(assembleFacts({ ...plan, notes: ['One', 'Two'] }).notes, 2);
});

test('only finite numbers under the known names get through', () => {
  const facts = { units: 3, elements: 'Secret', annotated_elements: Number.NaN, featurable_elements: { text: 'Secret' }, Secret: 1 };
  assert.deepEqual(checkedStepFacts('annotate', facts), { units: 3 });
});
