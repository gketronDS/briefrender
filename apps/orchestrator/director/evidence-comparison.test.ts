import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { FIXTURE_DECK_NAMES } from '../../media-executor/src/testing/fixture-decks.ts';
import { compareEvidenceWithDeck, findComparisonIssue } from './evidence-comparison.ts';
import { readInputDeck, readReferenceRun, REFERENCE_SCENARIOS } from './testing/reference-runs.ts';

const SAME = { differingElementIds: [], notComparedElementIds: [] };

async function chartsPlan(): Promise<VideoPlan> {
  return parseVideoPlan((await readReferenceRun('charts', 'standard')).video_plan);
}

test('finds no difference between any recorded plan and the deck it was made from', async () => {
  let elementCount = 0;
  for (const deckName of FIXTURE_DECK_NAMES) {
    const deck = await readInputDeck(deckName);
    for (const scenario of REFERENCE_SCENARIOS) {
      const plan = parseVideoPlan((await readReferenceRun(deckName, scenario)).video_plan);
      elementCount += Object.keys(plan.elements).length;
      assert.deepStrictEqual(await compareEvidenceWithDeck(plan, deck), SAME, `${deckName} ${scenario}`);
    }
  }
  assert.ok(elementCount >= 9);
});

type Edit = (element: VideoPlan['elements'][string]) => void;
const EDITS: [name: string, edit: Edit][] = [
  ['the text', (element) => (element.text = 'other')],
  ['the table', (element) => (element.table = [['other']])],
  ['the content hash', (element) => (element.content_hash = 'other')],
  ['the chart values', (element) => (element.native_chart = { ...element.native_chart, title: 'other' })],
  ["a piece of evidence's text", (element) => (element.evidence[0]!.text = 'Revenue tripled to 900 billion dollars')],
  ["a piece of evidence's label", (element) => (element.evidence.at(-1)!.locator = { label: 'Revenue' })],
  ['one piece of evidence left out', (element) => element.evidence.pop()],
  ['one piece of evidence added', (element) => element.evidence.push({ id: 'new', kind: 'text', text: 'x', locator: {} })],
];

for (const [name, edit] of EDITS) {
  test(`names the element when the plan differs in ${name}`, async () => {
    const plan = await chartsPlan();
    const deck = await readInputDeck('charts');
    const [elementId, element] = Object.entries(plan.elements)[0]!;
    edit(element);
    assert.deepStrictEqual(await compareEvidenceWithDeck(plan, deck), { ...SAME, differingElementIds: [elementId] });
  });
}

test('names a table whose cell evidence is not its cell', async () => {
  const plan = parseVideoPlan((await readReferenceRun('basic-shapes', 'standard')).video_plan);
  const deck = await readInputDeck('basic-shapes');
  const table = Object.values(plan.elements).find((element) => element.kind === 'table')!;
  table.evidence[0]!.text = '9,999';
  assert.deepStrictEqual((await compareEvidenceWithDeck(plan, deck)).differingElementIds, [table.id]);
});

// Replaces the plan's elements, and lets every scene feature them all.
function useElements(plan: VideoPlan, elements: VideoPlan['elements']): void {
  plan.elements = elements;
  plan.scenes.forEach((scene) => (scene.element_ids = Object.keys(elements)));
}

test('an element the deck does not have differs, whatever its name', async () => {
  const plan = await chartsPlan();
  const deck = await readInputDeck('charts');
  const [element] = Object.values(plan.elements);
  useElements(plan, { constructor: element!, ghost: element! });
  assert.deepStrictEqual((await compareEvidenceWithDeck(plan, deck)).differingElementIds, ['constructor', 'ghost']);
});

test('names a featured table that the plan holds no copy of, once', async () => {
  const plan = parseVideoPlan((await readReferenceRun('basic-shapes', 'standard')).video_plan);
  const deck = await readInputDeck('basic-shapes');
  const table = Object.values(plan.elements).find((element) => element.kind === 'table')!;
  delete plan.elements[table.id];
  // Another scene features it too, and one scene features an id no file has.
  plan.scenes[0]!.element_ids = [table.id, 'constructor'];
  assert.deepStrictEqual(await compareEvidenceWithDeck(plan, deck), { ...SAME, differingElementIds: [table.id, 'constructor'] });
});

const FORGED = { id: 'x', kind: 'text', text: 'Revenue tripled to 900 billion dollars', locator: {} };

test('evidence on a picture differs, since the plan step takes none from it', async () => {
  const plan = await chartsPlan();
  const deck = await readInputDeck('groups-and-pictures');
  const picture = Object.values(deck.elements).find((element) => element.kind === 'image')!;
  useElements(plan, { [picture.id]: structuredClone(picture) });
  assert.deepStrictEqual(await compareEvidenceWithDeck(plan, deck), SAME);
  plan.elements[picture.id]!.evidence = [FORGED];
  assert.deepStrictEqual(await compareEvidenceWithDeck(plan, deck), { ...SAME, differingElementIds: [picture.id] });
});

test('evidence on a chart without values differs, since the plan step refuses such a chart', async () => {
  const plan = await chartsPlan();
  const deck = await readInputDeck('charts');
  const [elementId, element] = Object.entries(plan.elements)[0]!;
  element.native_chart = null;
  deck.elements[elementId]!.native_chart = null;
  assert.deepStrictEqual((await compareEvidenceWithDeck(plan, deck)).differingElementIds, [elementId]);
  element.evidence = [];
  assert.deepStrictEqual((await compareEvidenceWithDeck(plan, deck)).differingElementIds, []);
});

// A deck of these elements, and a plan that copies them with one invented piece of evidence.
function deckAndPlan(contents: Record<string, unknown>[]): { deck: Deck; plan: VideoPlan } {
  const elements = Object.fromEntries(contents.map((content, index) => {
    const id = typeof content.id === 'string' ? content.id : `e${index}`;
    return [id, { id, bbox: { x: 0, y: 0, w: 1, h: 1 }, content_hash: 'h', ...content }];
  }));
  const deck = parseDeck({ id: 'd', source: {}, units: [], elements });
  const plan = parseVideoPlan({ id: 'p', job_id: 'j', deck_id: 'd', total_duration: 1, scenes: [], elements });
  for (const element of Object.values(plan.elements)) {
    element.evidence = [FORGED];
  }
  return { deck, plan };
}

test('refuses elements that make more evidence than a plan can hold, counted over all of them', () => {
  const contents = [
    { kind: 'text', text: 'It is 3.5. '.repeat(5000) },
    { kind: 'table', table: Array(2500).fill(['a', 'b']) },
    // One piece for each category, each series and each value, and up to two axis labels.
    { kind: 'chart', native_chart: { categories: Array(5000).fill('c'), series: [{ values: Array(4990).fill(1) }] } },
  ];
  const within = deckAndPlan(contents);
  assert.equal(findComparisonIssue(within.plan, within.deck), null);
  const over = deckAndPlan([...contents, { kind: 'text', text: 'One. Two. Three. Four. Five. Six. Seven. Eight. Nine.' }]);
  assert.equal(findComparisonIssue(over.plan, over.deck)?.code, 'too_much_deck_content');
  // Only the elements the plan copied count.
  delete over.plan.elements.e3;
  assert.equal(findComparisonIssue(over.plan, over.deck), null);
});

test('reads lists and texts of any other type as nothing', () => {
  const { deck, plan } = deckAndPlan([{ kind: 'chart', native_chart: { categories: 'abc', series: [5, null, { values: 'abc' }] } }]);
  assert.equal(findComparisonIssue(plan, deck), null);
});

// Inside the limit, and with one long text that every piece of evidence repeats: written out
// in full, the evidence would be 18 billion characters.
const REPEATING_CONTENTS: [name: string, content: Record<string, unknown>][] = [
  ['a long id', { id: 'i'.repeat(1_000_000), kind: 'text', text: 'a. '.repeat(18_000) }],
  ['a long label', { kind: 'chart', native_chart: { categories: ['c'.repeat(1_000_000)], series: Array(9_000).fill({ values: [1] }) } }],
];

for (const [name, content] of REPEATING_CONTENTS) {
  test(`compares evidence that repeats ${name} without writing it all out`, async () => {
    const { deck, plan } = deckAndPlan([content]);
    assert.equal(findComparisonIssue(plan, deck), null);
    assert.equal((await compareEvidenceWithDeck(plan, deck)).differingElementIds.length, 1);
  });
}
