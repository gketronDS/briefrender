import assert from 'node:assert/strict';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { decomposePptx } from './decompose-pptx.ts';
import { readFixtureDeck, readReferenceDeckJson } from './testing/fixture-decks.ts';

// Runs `body` with a fresh output folder, removed afterwards even when the test fails.
async function withOutputDir<T>(body: (outputDir: string) => Promise<T>): Promise<T> {
  const outputDir = await mkdtemp(join(tmpdir(), 'decompose-pptx-test-'));
  try {
    return await body(outputDir);
  } finally {
    await rm(outputDir, { recursive: true, force: true });
  }
}

// The deck as JSON would carry it, with every slide image set back to null,
// which is how the reference JSON has it.
function asJsonWithoutBackgrounds(deck: Deck): unknown {
  const units = deck.units.map((unit) => ({ ...unit, background: null }));
  return JSON.parse(JSON.stringify({ ...deck, units })) as unknown;
}

test('puts slide images in unit backgrounds and leaves the rest equal to the reference', async () => {
  const bytes = await readFixtureDeck('basic-shapes');
  await withOutputDir(async (outputDir) => {
    const result = await decomposePptx(bytes, 'basic-shapes.pptx', { outputDir });
    assert.equal(result.slideImages.status, 'rendered', JSON.stringify(result.slideImages));
    assert.equal(result.deck.units.length, 3);
    for (const unit of result.deck.units) {
      assert.ok(unit.background !== null, `${unit.id} has no background`);
      assert.equal(unit.background.media_type, 'image/png');
      await access(join(outputDir, unit.background.path as string));
    }
    assert.deepEqual(asJsonWithoutBackgrounds(result.deck), await readReferenceDeckJson('basic-shapes'));
  });
});

test('renderSlideImages false reports skipped and leaves backgrounds null', async () => {
  const bytes = await readFixtureDeck('basic-shapes');
  await withOutputDir(async (outputDir) => {
    const result = await decomposePptx(bytes, 'basic-shapes.pptx', {
      outputDir,
      renderSlideImages: false,
      // Never started: skipping must not even look for the programs.
      tools: { soffice: '/nonexistent/soffice', pdftoppm: '/nonexistent/pdftoppm' },
    });
    assert.deepEqual(result.slideImages, { status: 'skipped' });
    for (const unit of result.deck.units) {
      assert.equal(unit.background, null);
    }
    assert.deepEqual(JSON.parse(JSON.stringify(result.deck)), await readReferenceDeckJson('basic-shapes'));
  });
});
