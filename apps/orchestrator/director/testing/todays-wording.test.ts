import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FIXTURE_DECK_NAMES } from '../../../media-executor/src/testing/fixture-decks.ts';
import { ORIGINAL_PROMPTS } from './original-prompts.ts';
import { CURRENT_PROMPTS } from './prompt-record.ts';
import type { PromptWords } from './prompt-record.ts';
import { REFERENCE_SCENARIOS, readRecordedRun } from './reference-runs.ts';
import type { ReferenceRun } from './reference-runs.ts';
import { promptInTodaysWords, runInTodaysWords, templateFields } from './todays-wording.ts';

async function everyRecordedRun(): Promise<ReferenceRun[]> {
  const reads = FIXTURE_DECK_NAMES.flatMap((deck) => REFERENCE_SCENARIOS.map((scenario) => readRecordedRun(deck, scenario)));
  return Promise.all(reads);
}

// Other words around every field, in a new version.
function reworded(prompt: PromptWords): PromptWords {
  const templates = prompt.templates.map((template) => templateFields(template).map((field) => `New ${field}: {${field}}\n`).join(''));
  return { id: prompt.id, version: '20.0.0', templates };
}

test('with the original words, every recorded run stays exactly as recorded', async () => {
  for (const run of await everyRecordedRun()) {
    assert.deepStrictEqual(runInTodaysWords(run, ORIGINAL_PROMPTS), run);
  }
});

test('with other words, every value the reference filled in is kept', async () => {
  const rewordedPrompts = ORIGINAL_PROMPTS.map(reworded);
  const run = await readRecordedRun('charts', 'messy');
  const recordedRetry = run.calls.findLast((call) => call.stage === 'narration')?.prompt ?? '';
  const changedRetry = promptInTodaysWords(recordedRetry, rewordedPrompts);

  const evidenceLines = recordedRetry.split('\n').filter((line) => line.startsWith('- ['));
  assert.ok(evidenceLines.length > 0);
  assert.ok(changedRetry.includes(evidenceLines.join('\n')));
  const wordBudget = /at most (\d+) words/.exec(recordedRetry)?.[1];
  assert.ok(changedRetry.includes(`New word_budget: ${wordBudget}\n`));
  const unknownIds = /unknown evidence span ids: (.*?)\. Valid span ids are: /.exec(recordedRetry)?.[1];
  assert.ok(changedRetry.includes(`New bad_refs: ${unknownIds}\n`));
  assert.ok(!changedRetry.includes('Write the narration'));
});

test('a new prompt version is also put where the recording names the version', async () => {
  const run = runInTodaysWords(await readRecordedRun('basic-shapes', 'standard'), ORIGINAL_PROMPTS.map(reworded));
  const oldVersion = /version["']: ?["']1["']/;
  const newVersion = "{'id': 'annotate.table_summary', 'version': '20.0.0'}";
  assert.ok(run.calls.some((call) => call.stage === 'outline' && call.prompt.includes(newVersion)));
  assert.doesNotMatch(JSON.stringify([run.calls, run.annotated_deck, run.video_plan]), oldVersion);
});

test('a prompt that no original template made is refused', () => {
  assert.throws(() => promptInTodaysWords('Hello.'), /was not made from any template/);
});

test("today's prompts fill in the same fields as the originals", () => {
  for (const original of ORIGINAL_PROMPTS) {
    const today = CURRENT_PROMPTS.find((prompt) => prompt.id === original.id);
    original.templates.forEach((template, index) => {
      assert.deepEqual(
        templateFields(today?.templates[index] ?? '').sort(),
        templateFields(template).sort(),
        `Prompt ${original.id} has other {fields} than its first version, so the recordings cannot check its values: ` +
          'keep every field once (see "Fields" in docs/changing-a-prompt.md).',
      );
    });
  }
});
