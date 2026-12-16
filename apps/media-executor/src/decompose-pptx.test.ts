import assert from 'node:assert/strict';
import { access, chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { decomposePptx } from './decompose-pptx.ts';
import { DeckReadError } from './errors.ts';
import { readFixtureDeck, readReferenceDeckJson } from './testing/fixture-decks.ts';
import { rezipWith } from './testing/stored-zip.ts';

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

// Does the file exist? (Only used to look for the fake program's marker.)
async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

test('a refused deck writes nothing and starts no program', async () => {
  const basicShapes = await readFixtureDeck('basic-shapes');
  // (a) Cut short: refused when the zip is opened.
  const truncated = basicShapes.subarray(0, 1000);
  // (b) Slide 2's picture (shape 2) comes before its table frame (shape 3),
  // which is refused: the same edit as build-deck.test.ts uses.
  const refusedAfterPicture = await rezipWith(basicShapes, (name, data) => {
    if (name !== 'ppt/slides/slide2.xml') {
      return data;
    }
    const xml = new TextDecoder().decode(data);
    return xml.replace('<a:tbl>', '<a:tblX>').replace('</a:tbl>', '</a:tblX>');
  });
  const refusedDecks = [
    { name: 'the first 1000 bytes of basic-shapes', bytes: truncated },
    { name: 'basic-shapes with slide 2 table frame refused', bytes: refusedAfterPicture },
  ];

  for (const refusedDeck of refusedDecks) {
    const testDir = await mkdtemp(join(tmpdir(), 'decompose-pptx-test-'));
    try {
      const outputDir = join(testDir, 'out');
      await mkdir(outputDir);
      // A fake soffice that leaves a marker file behind whenever it is run.
      const markerPath = join(testDir, 'soffice-was-run');
      const soffice = join(testDir, 'fake-soffice');
      await writeFile(soffice, `#!/bin/sh\n: > '${markerPath}'\nexit 1\n`);
      await chmod(soffice, 0o755);

      await assert.rejects(
        decomposePptx(refusedDeck.bytes, 'refused.pptx', { outputDir, tools: { soffice } }),
        DeckReadError,
        refusedDeck.name,
      );
      assert.deepEqual(await readdir(outputDir), [], `${refusedDeck.name}: output folder`);
      assert.equal(await exists(markerPath), false, `${refusedDeck.name}: soffice was run`);
    } finally {
      await rm(testDir, { recursive: true, force: true });
    }
  }
});
