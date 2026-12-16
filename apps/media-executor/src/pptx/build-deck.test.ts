import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DeckReadError } from '../errors.ts';
import { FIXTURE_DECK_NAMES, readFixtureDeck, readReferenceDeckJson } from '../testing/fixture-decks.ts';
import { rezipWith } from '../testing/stored-zip.ts';
import { buildDeck } from './build-deck.ts';
import type { BuiltDeck } from './build-deck.ts';
import { openPptxPackage } from './zip.ts';

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

// Runs `body` with a fresh output folder, removed afterwards.
async function withOutputDir<T>(body: (outputDir: string) => Promise<T>): Promise<T> {
  const outputDir = await mkdtemp(join(tmpdir(), 'build-deck-test-'));
  try {
    return await body(outputDir);
  } finally {
    await rm(outputDir, { recursive: true, force: true });
  }
}

async function build(bytes: Uint8Array, filename: string): Promise<BuiltDeck> {
  return withOutputDir((outputDir) => buildDeck(bytes, filename, { outputDir }));
}

// The deck as JSON would carry it (NaN and the like become null).
function asJson(built: BuiltDeck): unknown {
  return JSON.parse(JSON.stringify(built.deck)) as unknown;
}

// A copy of `pptx` with one part's text changed by `edit`.
async function withPartText(pptx: Uint8Array, partName: string, edit: (xml: string) => string): Promise<Uint8Array> {
  return rezipWith(pptx, (name, data) => (name === partName ? edit(new TextDecoder().decode(data)) : data));
}

// A copy of `pptx` with one part replaced (or left out, with null).
async function withPart(pptx: Uint8Array, partName: string, replacement: Uint8Array | null): Promise<Uint8Array> {
  return rezipWith(pptx, (name, data) => (name === partName ? replacement : data));
}

// Expects buildDeck to fail with this DeckReadError code and a message matching `message`.
async function assertDeckFails(bytes: Uint8Array, code: string, message: RegExp): Promise<void> {
  await assert.rejects(build(bytes, 'edited.pptx'), (error: unknown) => {
    assert.ok(error instanceof DeckReadError, `expected a DeckReadError, got ${String(error)}`);
    assert.equal(error.code, code);
    assert.match(error.message, message);
    return true;
  });
}

const EMF_BYTES = new Uint8Array([0x01, 0x00, 0x00, 0x00, 0x6c, 0x00, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0]);
const BASIC_SHAPES_IMAGE = 'ppt/media/image1.png';
const BASIC_SHAPES_SLIDE_2 = 'ppt/slides/slide2.xml';

for (const name of FIXTURE_DECK_NAMES) {
  test(`matches the reference Deck for ${name}`, async () => {
    const bytes = await readFixtureDeck(name);
    await withOutputDir(async (outputDir) => {
      const built = await buildDeck(bytes, `${name}.pptx`, { outputDir });
      assert.deepEqual(asJson(built), await readReferenceDeckJson(name));

      for (const element of Object.values(built.deck.elements)) {
        if (element.raster === null) {
          continue;
        }
        const storedBytes = await readFile(join(outputDir, element.raster.path as string));
        assert.equal(sha256(storedBytes), element.raster.sha256, `${element.id} raster`);
      }
    });
  });
}

test('decomposing twice gives identical JSON and the deck id comes from the file hash', async () => {
  const bytes = await readFixtureDeck('groups-and-pictures');
  const first = await build(bytes, 'groups-and-pictures.pptx');
  const second = await build(bytes, 'groups-and-pictures.pptx');
  assert.equal(JSON.stringify(first.deck), JSON.stringify(second.deck));

  const fileSha = sha256(bytes);
  assert.equal(first.deck.id, `deck_${fileSha.slice(0, 16)}`);
  assert.deepEqual(first.deck.source, { format: 'pptx', filename: 'groups-and-pictures.pptx', sha256: fileSha });
});

test('a picture whose bytes are EMF, or whose image part is missing, is skipped but keeps its shape number', async () => {
  const basicShapes = await readFixtureDeck('basic-shapes');
  const withEmf = await build(await withPart(basicShapes, BASIC_SHAPES_IMAGE, EMF_BYTES), 'edited.pptx');
  const withoutImage = await build(await withPart(basicShapes, BASIC_SHAPES_IMAGE, null), 'edited.pptx');
  assert.deepEqual(withEmf.deck.units[1]?.element_ids, ['el_2_1', 'el_2_3']);
  assert.deepEqual(withoutImage.deck.units[1]?.element_ids, ['el_2_1', 'el_2_3']);
});

test('a truncated PNG with valid magic bytes is kept as an image', async () => {
  const basicShapes = await readFixtureDeck('basic-shapes');
  const pkgImage = await readImagePart(basicShapes);
  const truncated = pkgImage.slice(0, 20);
  const built = await build(await withPart(basicShapes, BASIC_SHAPES_IMAGE, truncated), 'edited.pptx');

  const picture = built.deck.elements['el_2_2'];
  assert.equal(picture?.kind, 'image');
  assert.equal(picture?.content_hash, sha256(truncated));
  assert.equal(picture?.raster?.media_type, 'image/png');
});

// The bytes of basic-shapes' picture, as a plain Uint8Array.
async function readImagePart(pptx: Uint8Array): Promise<Uint8Array> {
  const pkg = await openPptxPackage(pptx);
  const imageBytes = pkg.parts.get(BASIC_SHAPES_IMAGE);
  assert.ok(imageBytes !== undefined);
  return new Uint8Array(imageBytes);
}

test('missing parts and unclassifiable shapes behave as in the reference', async () => {
  const charts = await readFixtureDeck('charts');
  await assertDeckFails(await withPart(charts, 'ppt/charts/chart1.xml', null), 'missing_part', /slide 1/);

  const basicShapes = await readFixtureDeck('basic-shapes');
  const withoutNotes = await build(await withPart(basicShapes, 'ppt/notesSlides/notesSlide1.xml', null), 'edited.pptx');
  assert.equal(withoutNotes.deck.units[1]?.speaker_notes, '');

  // Slide 2's first shape is a text box: without its geometry and its txBox
  // flag, python-pptx cannot say what kind of shape it is.
  const unclassifiable = await withPartText(basicShapes, BASIC_SHAPES_SLIDE_2, (xml) =>
    xml.replace('<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>', '').replace(' txBox="1"', ''),
  );
  await assertDeckFails(unclassifiable, 'unsupported_content', /slide 2 shape 1/);
});

test('a picture with no embedded image fails the deck like the reference', async () => {
  const basicShapes = await readFixtureDeck('basic-shapes');
  const linked = await withPartText(basicShapes, BASIC_SHAPES_SLIDE_2, (xml) => xml.replace('r:embed=', 'r:link='));
  await assertDeckFails(linked, 'unembedded_picture', /slide 2 shape 2/);

  const noEmbed = await withPartText(basicShapes, BASIC_SHAPES_SLIDE_2, (xml) => xml.replace(' r:embed="rId2"', ''));
  await assertDeckFails(noEmbed, 'unembedded_picture', /slide 2 shape 2/);
});

test('refuses a deck whose charts together declare more data points than the limit', async () => {
  // Each edited chart declares 600000 categories: within the per-chart limit
  // (1,048,576) on its own, over it once both are counted for the deck.
  const firstCategoryCount = /(<c:cat>.*?<c:ptCount val=")\d+(")/;
  const declare600000 = (xml: string): string => xml.replace(firstCategoryCount, '$1600000$2');
  const charts = await readFixtureDeck('charts');
  const oneLargeChart = await withPartText(charts, 'ppt/charts/chart1.xml', declare600000);
  const twoLargeCharts = await withPartText(oneLargeChart, 'ppt/charts/chart2.xml', declare600000);

  const withOneLargeChart = await build(oneLargeChart, 'edited.pptx');
  const largeChart = withOneLargeChart.deck.elements['el_1_2']?.native_chart;
  assert.ok(largeChart !== undefined && largeChart !== null, 'slide 1 chart is in the deck');
  assert.equal((largeChart.categories as unknown[]).length, 600000);

  await assertDeckFails(twoLargeCharts, 'too_large', /together declare more than 1,048,576/);
});
