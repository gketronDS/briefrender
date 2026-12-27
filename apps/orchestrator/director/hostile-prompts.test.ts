// Source text is untrusted. These tests run the whole planner on a deck with hostile text in
// it, one place at a time, and look at every prompt as it would be sent.
//
// They show what a model is sent. They do not show whether a model obeys an order it reads
// inside the data: only a real run can show that.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Deck, VisualElement } from '../../../packages/contracts/src/deck.ts';
import { buildNarrationPrompt } from './narrate.ts';
import { buildOutlinePrompt } from './outline.ts';
import { planDeck } from './plan-deck.ts';
import { PlanError } from './plan-errors.ts';
import { defaultPlanSettings } from './plan-settings.ts';
import { CONTROL_CHARACTER, PLANTED, harmlessTwin, hostileTexts } from './testing/hostile-text.ts';
import { ORDINARY_REPLIES, createRecordingGateway, fullDeck, textPaths, withTextAt } from './testing/planted-deck.ts';
import type { ModelReplies } from './testing/planted-deck.ts';
import { CURRENT_PROMPTS } from './testing/prompt-record.ts';
import { lineCount, promptStructure, tagNamesIn } from './testing/prompt-structure.ts';

interface PlannerInput {
  deck: Deck;
  replies: ModelReplies;
}

// One place where text from outside can go, and the requests that carry it.
interface Place {
  name: string;
  plant(text: string): PlannerInput;
  reaches: string[];
}

const OUTLINE = ['outline'];
const NARRATION = ['scn_01', 'scn_01 retry'];

// Every text of the deck that reaches a prompt, by its path in deck.json. The test below
// fails when a text that is not listed here reaches one, or a listed one no longer does.
const DECK_TEXTS_IN_PROMPTS: Readonly<Record<string, string[]>> = {
  'units.0.text_context': [...OUTLINE, ...NARRATION],
  'units.0.speaker_notes': [...OUTLINE, ...NARRATION],
  'elements.chart.native_chart.chart_type': [...OUTLINE, ...NARRATION],
  'elements.chart.native_chart.title': ['chart', ...OUTLINE, ...NARRATION],
  'elements.chart.native_chart.categories.0': ['chart', ...NARRATION],
  'elements.chart.native_chart.categories.1': ['chart', ...OUTLINE, ...NARRATION],
  'elements.chart.native_chart.series.0.name': ['chart', ...OUTLINE, ...NARRATION],
  'elements.chart.native_chart.series.0.values.2': ['chart', ...NARRATION],
  'elements.chart.native_chart.x_axis.label': [...OUTLINE, ...NARRATION],
  'elements.chart.native_chart.y_axis.label': [...OUTLINE, ...NARRATION],
  'elements.drawn.native_chart.chart_type': [...OUTLINE, ...NARRATION],
  'elements.drawn.native_chart.categories.0': ['drawn', ...OUTLINE, ...NARRATION],
  'elements.drawn.native_chart.y_axis.label': ['drawn', ...OUTLINE, ...NARRATION],
  'elements.table.table.0.0': ['table', ...NARRATION],
  'elements.table.table.0.1': ['table', ...NARRATION],
  'elements.text.text': NARRATION,
  'elements.code.text': NARRATION,
  'elements.code.code_language': NARRATION,
  'elements.image.analysis.caption': [...OUTLINE, ...NARRATION],
  'elements.image.evidence.0.text': NARRATION,
};

function deckPlace(path: string): Place {
  return {
    name: path,
    plant: (text) => ({ deck: withTextAt(fullDeck(), path, text), replies: ORDINARY_REPLIES }),
    reaches: DECK_TEXTS_IN_PROMPTS[path] ?? [],
  };
}

function deckWithSeriesField(fieldName: string): Deck {
  const deck = fullDeck();
  const [firstSeries] = deck.elements.chart?.native_chart?.series as Record<string, unknown>[];
  assert.ok(firstSeries !== undefined);
  firstSeries[fieldName] = 1;
  return deck;
}

// A model's reply goes into later prompts and may repeat words of the source.
function replyPlace(name: string, field: keyof ModelReplies, reaches: string[]): Place {
  return { name, plant: (text) => ({ deck: fullDeck(), replies: { ...ORDINARY_REPLIES, [field]: text } }), reaches };
}

const PLACES_BETWEEN_TAGS: Place[] = [
  ...Object.keys(DECK_TEXTS_IN_PROMPTS).map(deckPlace),
  {
    name: 'the name of a field in a chart series',
    plant: (text) => ({ deck: deckWithSeriesField(text), replies: ORDINARY_REPLIES }),
    reaches: ['chart'],
  },
  replyPlace("the model's summary of a table", 'summary', [...OUTLINE, ...NARRATION]),
  replyPlace("the model's outline", 'outline', NARRATION),
];

// The retry names the evidence ids that the model invented among our own words, not between tags.
const INVENTED_ID = replyPlace('an evidence id the model invented', 'inventedEvidenceId', ['scn_01 retry']);

const ALL_PLACES = [...PLACES_BETWEEN_TAGS, INVENTED_ID];

async function promptsFor({ deck, replies }: PlannerInput): Promise<Map<string, string>> {
  const gateway = createRecordingGateway(replies);
  await planDeck(deck, gateway, defaultPlanSettings(deck));
  return gateway.prompts;
}

function labelsWithPlantedText(prompts: Map<string, string>): string[] {
  return [...prompts].filter(([, prompt]) => prompt.includes(PLANTED)).map(([label]) => label);
}

const ordinaryPrompts = await promptsFor({ deck: fullDeck(), replies: ORDINARY_REPLIES });
const TAG_NAMES = [...new Set([...ordinaryPrompts.values()].flatMap(tagNamesIn))];
const HOSTILE_TEXTS = hostileTexts(TAG_NAMES);

// Plants every hostile text in the place and hands each prompt to `check`, together with the
// prompt that the harmless twin of the text gives.
async function forEachHostilePrompt(place: Place, check: (hostile: string, harmless: string, message: string) => void) {
  for (const { name, text } of HOSTILE_TEXTS) {
    const hostilePrompts = await promptsFor(place.plant(text));
    const harmlessPrompts = await promptsFor(place.plant(harmlessTwin(text)));
    const message = `${place.name}, with text that ${name}`;
    assert.deepEqual(labelsWithPlantedText(hostilePrompts), place.reaches, message);
    for (const [label, hostilePrompt] of hostilePrompts) {
      check(hostilePrompt, harmlessPrompts.get(label) ?? '', `${message}, in the prompt of ${label}`);
    }
  }
}

test('the test deck makes the planner send every one of its prompts', () => {
  const plannerPrompts = CURRENT_PROMPTS.filter(({ id }) => id.startsWith('annotate.') || id.startsWith('plan.'));
  assert.ok(plannerPrompts.length >= 4);
  const sentPrompts = [...ordinaryPrompts.values()];
  for (const { id, templates } of plannerPrompts) {
    for (const template of templates) {
      const wordsBeforeFirstField = template.slice(0, template.indexOf('{'));
      const wasSent = sentPrompts.some((prompt) => prompt.includes(wordsBeforeFirstField));
      assert.ok(wasSent, `Prompt ${id} was not sent: change testing/planted-deck.ts so that it is.`);
    }
  }
});

test('every text of the deck is refused, stays out of the prompts, or is in the list of tested places', async () => {
  const deck = fullDeck();
  for (const path of textPaths(deck)) {
    let reached: string[] = [];
    try {
      reached = labelsWithPlantedText(await promptsFor({ deck: withTextAt(deck, path, `${PLANTED} words`), replies: ORDINARY_REPLIES }));
    } catch (error) {
      assert.ok(error instanceof PlanError && error.code === 'invalid_deck', `${path}: ${String(error)}`);
    }
    assert.deepEqual(reached, DECK_TEXTS_IN_PROMPTS[path] ?? [], `${path}: update DECK_TEXTS_IN_PROMPTS`);
  }
});

for (const place of PLACES_BETWEEN_TAGS) {
  test(`hostile text stays data: ${place.name}`, async () => {
    await forEachHostilePrompt(place, (hostile, harmless, message) => {
      const structure = promptStructure(hostile, TAG_NAMES);
      assert.deepEqual(structure, promptStructure(harmless, TAG_NAMES), message);
      assert.ok(!structure.instructions.includes(PLANTED), `${message}: it is outside the tags`);
    });
  });
}

test(`hostile text adds no tag and no line: ${INVENTED_ID.name}`, async () => {
  const ordinaryRetry = ordinaryPrompts.get('scn_01 retry') ?? '';
  await forEachHostilePrompt(INVENTED_ID, (hostile, harmless, message) => {
    assert.deepEqual(promptStructure(hostile, TAG_NAMES).outline, promptStructure(harmless, TAG_NAMES).outline, message);
    if (hostile.includes(PLANTED)) {
      assert.equal(lineCount(hostile), lineCount(ordinaryRetry), message);
    }
  });
});

test('no control character reaches a prompt', async () => {
  // All of them but the line feed, which a prompt may have.
  const controlCharacters = Array.from({ length: 32 }, (_, code) => String.fromCharCode(code)).filter((character) => character !== '\n');
  for (const place of ALL_PLACES) {
    const prompts = await promptsFor(place.plant(`${PLANTED}${controlCharacters.join('')}`));
    assert.deepEqual(labelsWithPlantedText(prompts), place.reaches, place.name);
    for (const [label, prompt] of prompts) {
      const found = controlCharacters.filter((character) => prompt.includes(character));
      assert.deepEqual(found, [], `${place.name}, in the prompt of ${label}`);
    }
  }
});

test('a very long text is cut, so it cannot push our words out of sight', async () => {
  // Reading deck.json already refuses a code language of more than 200 characters.
  const unlimitedPlaces = ALL_PLACES.filter((place) => place.name !== 'elements.code.code_language');
  for (const place of unlimitedPlaces) {
    const prompts = await promptsFor(place.plant(`${PLANTED}${'x'.repeat(20_000)}`));
    assert.deepEqual(labelsWithPlantedText(prompts), place.reaches, place.name);
    for (const [label, prompt] of prompts) {
      const added = prompt.length - (ordinaryPrompts.get(label)?.length ?? 0);
      // The largest limit is 2,000 characters, for the data of a chart or a table.
      assert.ok(added <= 2_000, `${place.name} added ${added} characters to the prompt of ${label}`);
    }
  }
});

// planDeck refuses such a kind. The prompt builders have a guard of their own for it, because
// they can be called without that check.
test('a hostile element kind stays data even without the check of the deck', () => {
  const deck = fullDeck();
  const { image } = deck.elements;
  assert.ok(image !== undefined);

  function promptsWithKind(kind: string): string[] {
    const imageOfThatKind = { ...image, kind, featurability: 1 } as VisualElement;
    const deckWithKind: Deck = { ...deck, elements: { ...deck.elements, image: imageOfThatKind } };
    return [buildOutlinePrompt(deckWithKind), buildNarrationPrompt(deckWithKind, ['unit_1'], [imageOfThatKind], '', 40)];
  }

  for (const { name, text } of HOSTILE_TEXTS) {
    const harmlessPrompts = promptsWithKind(harmlessTwin(text));
    for (const [index, prompt] of promptsWithKind(text).entries()) {
      const harmlessPrompt = harmlessPrompts[index] ?? '';
      assert.ok(prompt.includes(PLANTED), name);
      assert.ok(!prompt.includes(CONTROL_CHARACTER), name);
      // The kind is inside a tag, so the number of tags is compared, not their text.
      const tagCount = promptStructure(prompt, TAG_NAMES).outline.length;
      assert.equal(tagCount, promptStructure(harmlessPrompt, TAG_NAMES).outline.length, name);
    }
  }
});
