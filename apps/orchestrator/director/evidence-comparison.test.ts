import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { FIXTURE_DECK_NAMES } from '../../media-executor/src/testing/fixture-decks.ts';
import { compareEvidenceWithDeck } from './evidence-comparison.ts';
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

test('an element the deck does not have differs, whatever its name', async () => {
  const plan = await chartsPlan();
  const deck = await readInputDeck('charts');
  const [element] = Object.values(plan.elements);
  plan.elements = { constructor: element!, ghost: element! };
  assert.deepStrictEqual((await compareEvidenceWithDeck(plan, deck)).differingElementIds, ['constructor', 'ghost']);
});

const FORGED = { id: 'x', kind: 'text', text: 'Revenue tripled to 900 billion dollars', locator: {} };

test('evidence on a picture differs, since the plan step takes none from it', async () => {
  const plan = await chartsPlan();
  const deck = await readInputDeck('groups-and-pictures');
  const picture = Object.values(deck.elements).find((element) => element.kind === 'image')!;
  plan.elements = { [picture.id]: structuredClone(picture) };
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
