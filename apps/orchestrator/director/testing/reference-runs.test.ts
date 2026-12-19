import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DeckSchema } from '../../../../packages/contracts/src/deck.ts';
import { parseVideoPlan, planNotes } from '../../../../packages/contracts/src/video-plan.ts';
import { FIXTURE_DECK_NAMES } from '../../../media-executor/src/testing/fixture-decks.ts';
import { REFERENCE_SCENARIOS, readFunctionCases, readInputDeck, readPythonTextCases, readReferenceRun } from './reference-runs.ts';

const RETRY_MARKER = 'Your previous response cited unknown evidence span ids';

test('every recorded VideoPlan parses and writes back unchanged', async (t) => {
  for (const deck of FIXTURE_DECK_NAMES) {
    for (const scenario of REFERENCE_SCENARIOS) {
      await t.test(`${deck} ${scenario}`, async () => {
        const run = await readReferenceRun(deck, scenario);
        const written = JSON.parse(JSON.stringify(parseVideoPlan(run.video_plan)));
        assert.deepStrictEqual(written, run.video_plan);
      });
    }
  }
});

test('every recorded annotated deck parses with DeckSchema', async () => {
  for (const deck of FIXTURE_DECK_NAMES) {
    for (const scenario of REFERENCE_SCENARIOS) {
      const run = await readReferenceRun(deck, scenario);
      assert.doesNotThrow(() => DeckSchema.parse(run.annotated_deck), `${deck} ${scenario}`);
    }
  }
});

test('every run has exactly one outline call', async () => {
  for (const deck of FIXTURE_DECK_NAMES) {
    for (const scenario of REFERENCE_SCENARIOS) {
      const run = await readReferenceRun(deck, scenario);
      const outlineCalls = run.calls.filter((call) => call.stage === 'outline');
      assert.equal(outlineCalls.length, 1, `${deck} ${scenario}`);
    }
  }
});

test("annotate calls are 'complete' and the others 'structured'", async () => {
  for (const deck of FIXTURE_DECK_NAMES) {
    for (const scenario of REFERENCE_SCENARIOS) {
      const run = await readReferenceRun(deck, scenario);
      for (const call of run.calls) {
        const expectedMethod = call.stage === 'annotate' ? 'complete' : 'structured';
        assert.equal(call.method, expectedMethod, `${deck} ${scenario} ${call.stage}`);
      }
    }
  }
});

test('the messy runs contain retries', async () => {
  for (const deck of FIXTURE_DECK_NAMES) {
    const run = await readReferenceRun(deck, 'messy');
    const retries = run.calls.filter((call) => call.stage === 'narration' && call.prompt.includes(RETRY_MARKER));
    assert.ok(retries.length >= 1, deck);
  }
});

test('the messy VideoPlans carry a note', async () => {
  for (const deck of FIXTURE_DECK_NAMES) {
    const run = await readReferenceRun(deck, 'messy');
    const notes = planNotes(parseVideoPlan(run.video_plan));
    assert.ok(notes.length >= 1, deck);
  }
});

test('the input decks and the case files load', async () => {
  for (const deck of FIXTURE_DECK_NAMES) {
    const inputDeck = await readInputDeck(deck);
    assert.ok(inputDeck.units.length >= 1, deck);
  }
  assert.ok((await readFunctionCases()).length > 0);
  assert.ok((await readPythonTextCases()).length > 0);
});

const EXPECTED_FUNCTION_CASE_COUNTS = {
  scene_target_seconds: 8,
  derive_target_duration: 4,
  trim_to_word_budget: 6,
  padded_bbox: 5,
  build_focus_order: 7,
  _normalize_scene_groups: 9,
};

const EXPECTED_PYTHON_TEXT_CASE_COUNTS = {
  sanitize_for_prompt: 6,
  repr: 24,
  'json.dumps': 24,
  round: 10,
  format: 7,
  'str.split': 7,
  'str.strip': 7,
  sentence_split: 6,
  _verbatim: 5,
};

function countByFunction(cases: { function: string }[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const oneCase of cases) {
    counts[oneCase.function] = (counts[oneCase.function] ?? 0) + 1;
  }
  return counts;
}

test('the function cases have the pinned functions and counts', async () => {
  assert.deepStrictEqual(countByFunction(await readFunctionCases()), EXPECTED_FUNCTION_CASE_COUNTS);
});

test('the Python text cases have the pinned functions and counts', async () => {
  assert.deepStrictEqual(countByFunction(await readPythonTextCases()), EXPECTED_PYTHON_TEXT_CASE_COUNTS);
});

test('every messy VideoPlan has exactly two scenes', async () => {
  for (const deck of FIXTURE_DECK_NAMES) {
    const run = await readReferenceRun(deck, 'messy');
    assert.equal(parseVideoPlan(run.video_plan).scenes.length, 2, deck);
  }
});

test("no recorded prompt contains the schema text the reference's gateway appends", async () => {
  for (const deck of FIXTURE_DECK_NAMES) {
    for (const scenario of REFERENCE_SCENARIOS) {
      const run = await readReferenceRun(deck, scenario);
      for (const call of run.calls) {
        assert.ok(!call.prompt.includes('Respond with a valid JSON object matching this schema'), `${deck} ${scenario}`);
      }
    }
  }
});
