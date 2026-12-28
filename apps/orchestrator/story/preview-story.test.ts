import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withBudgetGuard } from '../gateway/budget-guard.ts';
import { previewStory } from './preview-story.ts';
import { proposeStory } from './propose-story.ts';
import { defaultStorySettings } from './story-limits.ts';
import { EXAMPLE_REQUEST, exampleMaterial, examplePassage, repliesByStage, verdictsFor } from './testing/example-story.ts';

const SETTINGS = defaultStorySettings();

// Four bytes for each character, the most a character can take, in words of the longest quote.
const WIDE_QUOTE = '\u{1d465}'.repeat(150);

function largestMaterial() {
  const passages = Array.from({ length: 30 }, (_, index) => examplePassage(`p${index + 1}`, Array.from({ length: 12 }, () => WIDE_QUOTE).join(' ')));
  const gaps = Array.from({ length: 500 }, () => ({ place: 'page 1', code: 'gap', reason: '\u{1d465}'.repeat(200) }));
  return { ...exampleMaterial(passages), title: '\u{1d465}'.repeat(100), gaps };
}

test('the preview sends nothing and says how much is read', () => {
  const preview = previewStory(exampleMaterial(), EXAMPLE_REQUEST, SETTINGS);
  assert.equal(preview.passagesRead, 2);
  assert.equal(preview.maxRequests, 3);
  assert.ok(preview.expectedCostUsd > 0 && preview.expectedCostUsd < preview.maxCostUsd);
  assert.match(preview.digest, /^[0-9a-f]{64}$/);
});

test('the largest run stays inside what the preview allows', async () => {
  const material = largestMaterial();
  const request = { audience: 'executive' as const, outcome: '\u{1d465}'.repeat(100) };
  const preview = previewStory(material, request, SETTINGS);
  assert.equal(preview.passagesRead, null);

  const statements = [1, 2, 3].map(() => ({ text: 'It is so.', quotes: [1, 2].map(() => ({ passage_id: 'p1', quote: WIDE_QUOTE })) }));
  // One point too many and a title too long, so that the writer is asked twice.
  const largest = { title: 'x'.repeat(80), points: Array.from({ length: 8 }, () => ({ heading: 'So', statements })), left_out: [] };
  const gateway = repliesByStage({
    'story.select': Array.from({ length: preview.maxRequests - 3 }, () => ({ passage_ids: material.passages.map((passage) => passage.id) })),
    'story.propose': [largest, largest],
    'story.check': [verdictsFor([])],
  });
  // The guard refuses a request that is too large, one too many, or one over the price.
  const guarded = withBudgetGuard(gateway, { maxRequests: preview.maxRequests, maxCostUsd: preview.maxCostUsd });
  // Nothing is supported in the end; what counts is that no request was refused on the way.
  await assert.rejects(proposeStory(material, request, guarded, SETTINGS), /No point could be proven/);
  assert.equal(gateway.received.length, preview.maxRequests);
  assert.ok(preview.maxRequests > 4);
});

test('another source, viewer, outcome or model needs another approval', () => {
  const digests = [
    previewStory(exampleMaterial(), EXAMPLE_REQUEST, SETTINGS),
    previewStory({ ...exampleMaterial(), title: 'Another' }, EXAMPLE_REQUEST, SETTINGS),
    previewStory(exampleMaterial(), { ...EXAMPLE_REQUEST, audience: 'public' }, SETTINGS),
    previewStory(exampleMaterial(), { ...EXAMPLE_REQUEST, outcome: 'Bake bread' }, SETTINGS),
    previewStory(exampleMaterial(), EXAMPLE_REQUEST, { ...SETTINGS, check: SETTINGS.select }),
  ].map((preview) => preview.digest);
  assert.equal(new Set(digests).size, digests.length);
  assert.equal(previewStory(exampleMaterial(), EXAMPLE_REQUEST, SETTINGS).digest, digests[0]);
});
