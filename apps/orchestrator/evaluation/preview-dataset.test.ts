import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultPlanSettings } from '../director/plan-settings.ts';
import { previewPlanRun } from '../director/preview.ts';
import { deckOfCase } from './case-deck.ts';
import { previewDataset, previewLines } from './preview-dataset.ts';
import { sampleCase } from './testing/sample-dataset.ts';

test('each case has the figures of the plan preview, and the total adds them up', async () => {
  const cases = [sampleCase('a'), sampleCase('b')];
  const preview = await previewDataset(cases);
  const caseDeck = deckOfCase(cases[0]!);
  assert.ok(caseDeck.status === 'made');
  const expected = await previewPlanRun(caseDeck.deck, defaultPlanSettings(caseDeck.deck));

  const [first] = preview.cases;
  assert.ok(first?.status === 'previewed');
  // One outline and two scenes, and each scene may be asked once more.
  assert.equal(first.requests, 3);
  assert.equal(first.maxRequests, expected.maxRequests);
  assert.equal(first.maxRequests, 5);
  assert.equal(first.expectedCostUsd, expected.expectedCostUsd);
  assert.equal(first.maxCostUsd, expected.maxCostUsd);
  assert.deepEqual(first.models, ['claude-sonnet-5-5']);

  assert.equal(preview.total.requests, 6);
  assert.equal(preview.total.maxRequests, 10);
  assert.equal(preview.total.maxCostUsd, Number((2 * expected.maxCostUsd).toFixed(4)));
  const printed = previewLines(preview).join('\n');
  assert.match(printed, /Nothing has been sent/);
  assert.match(printed, /^Total +6 \(up to 10\) .*claude-sonnet-5-5$/m);
});

test('a case that cannot be previewed is named, and the total says that it is missing', async () => {
  const undrawable = sampleCase('undrawable');
  undrawable.brief.slides[0]!.heading = '日本';
  const preview = await previewDataset([undrawable, sampleCase('fine')]);
  assert.equal(preview.total.requests, 3);
  const printed = previewLines(preview).join('\n');
  assert.match(printed, /undrawable: cannot be previewed \(characters_not_drawable\)/);
  assert.match(printed, /The total leaves out 1 case\(s\) that cannot be previewed\./);
});
