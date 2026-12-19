import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseDeck, skippedShapes } from '../../../../packages/contracts/src/deck.ts';
import { DeckReadError } from '../errors.ts';
import { FIXTURE_DECK_NAMES, readFixtureDeck, readReferenceDeckJson } from '../testing/fixture-decks.ts';
import { makeStoredZip, rezipWith } from '../testing/stored-zip.ts';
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

test('missing or unparseable parts and unclassifiable shapes: the notes are optional, the shape is skipped', async () => {
  const charts = await readFixtureDeck('charts');
  const withoutChart = await build(await withPart(charts, 'ppt/charts/chart1.xml', null), 'edited.pptx');
  assert.deepEqual(
    skippedShapes(withoutChart.deck).map((shape) => [shape.slide, shape.shape_index, shape.code]),
    [[1, 2, 'missing_part']],
  );
  assert.match(skippedShapes(withoutChart.deck)[0]?.reason ?? '', /^slide 1 shape 2: .*chart part is missing/);

  // A chart part that cannot be parsed skips its chart; it does not refuse the deck.
  const unclosedChartPart = (xml: string): string => xml.replace('</c:chartSpace>', '');
  const withBrokenChart = await build(await withPartText(charts, 'ppt/charts/chart1.xml', unclosedChartPart), 'edited.pptx');
  assert.deepEqual(
    skippedShapes(withBrokenChart.deck).map((shape) => [shape.slide, shape.shape_index, shape.code]),
    [[1, 2, 'invalid_xml']],
  );
  assert.match(skippedShapes(withBrokenChart.deck)[0]?.reason ?? '', /^slide 1 shape 2: .*Invalid XML in ppt\/charts\/chart1\.xml/);

  const basicShapes = await readFixtureDeck('basic-shapes');
  const withoutNotes = await build(await withPart(basicShapes, 'ppt/notesSlides/notesSlide1.xml', null), 'edited.pptx');
  assert.equal(withoutNotes.deck.units[1]?.speaker_notes, '');

  // Slide 2's first shape is a text box: without its geometry and its txBox
  // flag, python-pptx cannot say what kind of shape it is.
  const unclassifiable = await withPartText(basicShapes, BASIC_SHAPES_SLIDE_2, (xml) =>
    xml.replace('<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>', '').replace(' txBox="1"', ''),
  );
  const builtUnclassifiable = await build(unclassifiable, 'edited.pptx');
  assert.deepEqual(
    skippedShapes(builtUnclassifiable.deck).map((shape) => [shape.slide, shape.shape_index, shape.code]),
    [[2, 1, 'unsupported_content']],
  );
});

test('a picture with no embedded image is skipped, where the reference fails the deck', async () => {
  const basicShapes = await readFixtureDeck('basic-shapes');
  const linked = await withPartText(basicShapes, BASIC_SHAPES_SLIDE_2, (xml) => xml.replace('r:embed=', 'r:link='));
  const noEmbed = await withPartText(basicShapes, BASIC_SHAPES_SLIDE_2, (xml) => xml.replace(' r:embed="rId2"', ''));
  for (const bytes of [linked, noEmbed]) {
    const built = await build(bytes, 'edited.pptx');
    const [skipped, ...others] = skippedShapes(built.deck);
    assert.equal(others.length, 0);
    assert.equal(skipped?.code, 'unembedded_picture');
    assert.match(skipped?.reason ?? '', /^slide 2 shape 2: picture has no embedded image/);
  }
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

// --- hand-broken decks (round 1) ---------------------------------------------------
// Each deck below was also run through the Python reference (see the
// task5-edge README outside the repository): the reference fails on every
// deck in the first list and reads both decks in the second one.

const SLIDE_1 = 'ppt/slides/slide1.xml';
const SLIDE_1_RELS = 'ppt/slides/_rels/slide1.xml.rels';
const SLIDE_2_RELS = 'ppt/slides/_rels/slide2.xml.rels';
const LAYOUT_1 = 'ppt/slideLayouts/slideLayout1.xml';
const MASTER_1 = 'ppt/slideMasters/slideMaster1.xml';
const NOTES_1 = 'ppt/notesSlides/notesSlide1.xml';
const RELATIONSHIP_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const TEXT_BOX_GEOMETRY = '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
// The position of layout 1's title placeholder; without it, slide 1's title
// has to inherit from the master.
const LAYOUT_1_TITLE_XFRM = '<a:xfrm><a:off x="685800" y="2130425"/><a:ext cx="7772400" cy="1470025"/></a:xfrm>';
const MASTER_PICTURE_PLACEHOLDER =
  '<p:pic><p:nvPicPr><p:cNvPr id="99" name="Picture Placeholder"/><p:cNvPicPr/><p:nvPr><p:ph type="pic" idx="99"/></p:nvPr></p:nvPicPr>' +
  '<p:blipFill/><p:spPr/></p:pic>';

type PartEdits = Record<string, (xml: string) => string>;

// basic-shapes with the given text edits, part by part.
async function editedBasicShapes(edits: PartEdits): Promise<Uint8Array> {
  const basicShapes = await readFixtureDeck('basic-shapes');
  return rezipWith(basicShapes, (name, data) => {
    const edit = edits[name];
    return edit === undefined ? data : edit(new TextDecoder().decode(data));
  });
}

function withRelationship(relationshipXml: string): (xml: string) => string {
  return (xml) => xml.replace('</Relationships>', `${relationshipXml}</Relationships>`);
}

interface BrokenDeckCase {
  name: string;
  edits: PartEdits;
  code: string;
  // Names the slide, the shape where the failure belongs to one, and the cause.
  message: RegExp;
  // True when the problem is not in one shape (slide, notes), so the whole
  // deck is refused. Otherwise the shape is skipped and the deck is read.
  refusesDeck?: boolean;
  // How many shapes are skipped; 1 unless the edit breaks several the same way.
  skippedCount?: number;
}

const BROKEN_DECK_CASES: BrokenDeckCase[] = [
  {
    name: 'a slide with no p:spTree',
    edits: { [BASIC_SHAPES_SLIDE_2]: (xml) => xml.replaceAll('p:spTree>', 'p:spTreeX>') },
    code: 'invalid_xml',
    message: /slide 2 \(ppt\/slides\/slide2\.xml\): no p:cSld\/p:spTree/,
    refusesDeck: true,
  },
  {
    name: 'a placeholder type that does not exist',
    edits: { [SLIDE_1]: (xml) => xml.replace('type="ctrTitle"', 'type="bogus"') },
    code: 'invalid_xml',
    message: /slide 1 shape 1: placeholder type "bogus"/,
  },
  {
    name: 'a placeholder idx that is not a number',
    edits: { [SLIDE_1]: (xml) => xml.replace('<p:ph type="ctrTitle"/>', '<p:ph type="ctrTitle" idx="x"/>') },
    code: 'invalid_xml',
    message: /slide 1 shape 1: placeholder idx "x"/,
  },
  {
    name: 'inheriting through a layout placeholder of type hdr',
    edits: { [LAYOUT_1]: (xml) => xml.replace('type="ctrTitle"', 'type="hdr"').replace(LAYOUT_1_TITLE_XFRM, '') },
    code: 'unsupported_content',
    message: /slide 1 shape 1: .*type "hdr"/,
  },
  {
    name: 'a master whose first placeholder is a picture',
    edits: {
      [LAYOUT_1]: (xml) => xml.replace(LAYOUT_1_TITLE_XFRM, ''),
      [MASTER_1]: (xml) => xml.replace('</p:grpSpPr>', `</p:grpSpPr>${MASTER_PICTURE_PLACEHOLDER}`),
    },
    code: 'unsupported_content',
    message: /slide 1 shape 1: the slide master has a p:pic placeholder/,
  },
  {
    name: 'a shape with no p:spPr',
    edits: { [BASIC_SHAPES_SLIDE_2]: (xml) => xml.replace(/<p:spPr>.*?<\/p:spPr>/, '') },
    code: 'invalid_xml',
    message: /slide 2 shape 1: p:sp has no spPr/,
  },
  {
    name: 'a graphic frame with no p:xfrm',
    edits: { [BASIC_SHAPES_SLIDE_2]: (xml) => xml.replace(/<p:xfrm>.*?<\/p:xfrm>/, '') },
    code: 'invalid_xml',
    message: /slide 2 shape 3: p:graphicFrame has no xfrm/,
  },
  {
    name: 'an a:off with no x',
    edits: { [BASIC_SHAPES_SLIDE_2]: (xml) => xml.replace('<a:off x="914400" y="914400"/>', '<a:off y="914400"/>') },
    code: 'invalid_xml',
    message: /slide 2 shape 1: a:off has no x/,
  },
  {
    name: 'a position that is not a number',
    edits: { [BASIC_SHAPES_SLIDE_2]: (xml) => xml.replace('<a:off x="914400"', '<a:off x="abc"') },
    code: 'invalid_xml',
    message: /slide 2 shape 1: a:off x="abc"/,
  },
  {
    name: 'ink (p:contentPart)',
    // The ink takes the place of the first shape (the text box), so the other
    // shapes keep their positions and can be compared with the unbroken deck.
    edits: { [BASIC_SHAPES_SLIDE_2]: (xml) => xml.replace(/<p:sp>.*?<\/p:sp>/, '<p:contentPart r:id="rId2"/>') },
    code: 'unsupported_content',
    message: /slide 2 shape 1: ink \(p:contentPart\)/,
  },
  {
    name: 'a shape id that is not a number',
    edits: { [BASIC_SHAPES_SLIDE_2]: (xml) => xml.replace('id="2" name="TextBox 1"', 'id="x" name="TextBox 1"') },
    code: 'invalid_xml',
    message: /slide 2 shape 1: shape id "x"/,
  },
  {
    name: 'a graphic frame with no a:graphicData',
    edits: { [BASIC_SHAPES_SLIDE_2]: (xml) => xml.replaceAll('a:graphicData', 'a:graphicDataX') },
    code: 'invalid_xml',
    message: /slide 2 shape 3: graphic frame has no a:graphic\/a:graphicData/,
  },
  {
    name: 'a table graphic frame with no a:tbl',
    edits: { [BASIC_SHAPES_SLIDE_2]: (xml) => xml.replace('<a:tbl>', '<a:tblX>').replace('</a:tbl>', '</a:tblX>') },
    code: 'invalid_xml',
    message: /slide 2 shape 3: table graphic frame has no a:tbl/,
  },
  {
    name: 'a picture whose relationship is external',
    edits: {
      [SLIDE_2_RELS]: (xml) =>
        xml.replace('Target="../media/image1.png"', 'Target="https://example.com/image1.png" TargetMode="External"'),
    },
    code: 'unembedded_picture',
    message: /slide 2 shape 2: picture has no embedded image/,
  },
  {
    name: 'a shape with no geometry and no p:cNvSpPr',
    edits: { [BASIC_SHAPES_SLIDE_2]: (xml) => xml.replace('<p:cNvSpPr txBox="1"/>', '').replace(TEXT_BOX_GEOMETRY, '') },
    code: 'invalid_xml',
    message: /slide 2 shape 1: .*cNvSpPr/,
  },
  {
    name: 'a shape with no geometry and a txBox that is not a boolean',
    edits: { [BASIC_SHAPES_SLIDE_2]: (xml) => xml.replace('txBox="1"', 'txBox="yes"').replace(TEXT_BOX_GEOMETRY, '') },
    code: 'invalid_xml',
    message: /slide 2 shape 1: txBox="yes"/,
  },
  {
    name: 'two layout relationships on a slide whose placeholder inherits',
    edits: {
      [SLIDE_1_RELS]: withRelationship(
        `<Relationship Id="rId9" Type="${RELATIONSHIP_TYPE}/slideLayout" Target="../slideLayouts/slideLayout2.xml"/>`,
      ),
    },
    code: 'unsupported_content',
    message: /slide 1 shape 1: .*more than one slide layout/,
    // Slide 1's title and subtitle both inherit from the layout.
    skippedCount: 2,
  },
  {
    name: 'no layout relationship on a slide whose placeholder inherits',
    edits: { [SLIDE_1_RELS]: (xml) => xml.replace(/<Relationship [^>]*slideLayout"[^>]*\/>/, '') },
    code: 'missing_part',
    message: /slide 1 shape 1: .*has no slide layout/,
    // Slide 1's title and subtitle both inherit from the layout.
    skippedCount: 2,
  },
  {
    name: 'two notes slide relationships',
    edits: {
      [SLIDE_2_RELS]: withRelationship(
        `<Relationship Id="rId9" Type="${RELATIONSHIP_TYPE}/notesSlide" Target="../notesSlides/notesSlide2.xml"/>`,
      ),
    },
    code: 'unsupported_content',
    message: /slide 2 has more than one notes slide/,
    refusesDeck: true,
  },
  {
    name: 'an external notes slide relationship',
    edits: {
      [SLIDE_2_RELS]: (xml) =>
        xml.replace('Target="../notesSlides/notesSlide1.xml"', 'Target="https://example.com/notes.xml" TargetMode="External"'),
    },
    code: 'missing_part',
    message: /slide 2: the notes slide is outside the deck/,
    refusesDeck: true,
  },
  {
    name: 'a notes slide with no body placeholder',
    edits: { [NOTES_1]: (xml) => xml.replace('type="body"', 'type="dt"') },
    code: 'unsupported_content',
    message: /slide 2: the notes slide has no body/,
    refusesDeck: true,
  },
  {
    name: 'a graphic frame whose a:graphicData has no uri',
    edits: {
      [BASIC_SHAPES_SLIDE_2]: (xml) => xml.replace(' uri="http://schemas.openxmlformats.org/drawingml/2006/table"', ''),
    },
    code: 'invalid_xml',
    message: /slide 2 shape 3: graphic frame has no a:graphicData@uri/,
  },
  {
    name: 'a slide layout that is not well-formed XML',
    edits: { [LAYOUT_1]: (xml) => xml.replace('</p:sldLayout>', '') },
    code: 'invalid_xml',
    message: /slide 1 shape 1: .*Invalid XML in ppt\/slideLayouts\/slideLayout1\.xml/,
    // Slide 1's title and subtitle both inherit from the layout.
    skippedCount: 2,
  },
  {
    name: 'a slide part that is not well-formed XML',
    edits: { [BASIC_SHAPES_SLIDE_2]: (xml) => xml.replace('</p:sld>', '') },
    code: 'invalid_xml',
    message: /Invalid XML in ppt\/slides\/slide2\.xml/,
    refusesDeck: true,
  },
  {
    name: 'a notes slide placeholder type that does not exist',
    edits: { [NOTES_1]: (xml) => xml.replace('type="sldImg"', 'type="bogus"') },
    code: 'invalid_xml',
    message: /slide 2: .*placeholder type "bogus"/,
    refusesDeck: true,
  },
];

// basic-shapes as committed, read once and shared by the cases below.
let unbrokenBasicShapesDeck: Promise<BuiltDeck> | null = null;
function unbrokenBasicShapes(): Promise<BuiltDeck> {
  unbrokenBasicShapesDeck ??= readFixtureDeck('basic-shapes').then((bytes) => build(bytes, 'basic-shapes.pptx'));
  return unbrokenBasicShapesDeck;
}

// A skipped shape must not disturb the rest of its slide: every element that
// is not on a skipped shape is exactly as in the unbroken deck (same id, so
// nothing was renumbered), and each slide lists the same elements less the
// skipped ones.
function assertOnlySkippedShapesChanged(built: BuiltDeck, unbroken: BuiltDeck): void {
  const skippedIds = new Set(
    skippedShapes(built.deck).map((shape) => `el_${shape.slide}_${shape.shape_index}`),
  );
  const keptElements = Object.entries(unbroken.deck.elements).filter(([id]) => !skippedIds.has(id));
  assert.deepEqual(built.deck.elements, Object.fromEntries(keptElements));
  const expectedElementIds = unbroken.deck.units.map((unit) => unit.element_ids.filter((id) => !skippedIds.has(id)));
  const actualElementIds = built.deck.units.map((unit) => unit.element_ids);
  assert.deepEqual(actualElementIds, expectedElementIds);
}

test('hand-broken decks that the reference refuses are refused here with a DeckReadError, or the broken shape is skipped', async (t) => {
  // One subtest per deck, so one failure does not hide the others.
  for (const brokenCase of BROKEN_DECK_CASES) {
    await t.test(brokenCase.name, async () => {
      const bytes = await editedBasicShapes(brokenCase.edits);
      if (brokenCase.refusesDeck === true) {
        await assert.rejects(build(bytes, 'edited.pptx'), (error: unknown) => {
          assert.ok(error instanceof DeckReadError, `expected a DeckReadError, got ${String(error)}`);
          assert.equal(error.code, brokenCase.code);
          assert.match(error.message, brokenCase.message);
          return true;
        });
        return;
      }
      const built = await build(bytes, 'edited.pptx');
      const skipped = skippedShapes(built.deck);
      assert.equal(skipped.length, brokenCase.skippedCount ?? 1, JSON.stringify(skipped));
      assert.equal(skipped[0]?.code, brokenCase.code);
      assert.match(skipped[0]?.reason ?? '', brokenCase.message);
      assertOnlySkippedShapesChanged(built, await unbrokenBasicShapes());
    });
  }
});

test('a deck that is refused leaves no files behind', async () => {
  // Slide 2's picture (shape 2) is read before the slide's notes, which are refused.
  const refusedAfterPicture = await editedBasicShapes({ [NOTES_1]: (xml) => xml.replace('type="body"', 'type="dt"') });
  await withOutputDir(async (outputDir) => {
    await assert.rejects(buildDeck(refusedAfterPicture, 'edited.pptx', { outputDir }), DeckReadError);
    assert.deepEqual(await readdir(outputDir), []);
  });
});

test('a package whose main part is not a presentation is refused', async () => {
  // A Word document's parts under a .pptx name: the package relationship
  // points at word/document.xml, whose root is w:document. The reference
  // (python-pptx) refuses it because the main part is not a presentation.
  const wordAsPptx = makeStoredZip([
    {
      name: '[Content_Types].xml',
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>',
    },
    {
      name: '_rels/.rels',
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '</Relationships>',
    },
    {
      name: 'word/document.xml',
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        '<w:body><w:p><w:r><w:t>Quarterly report</w:t></w:r></w:p></w:body></w:document>',
    },
  ]);

  await withOutputDir(async (outputDir) => {
    await assert.rejects(buildDeck(wordAsPptx, 'report.pptx', { outputDir }), {
      code: 'unsupported_content',
      message: 'Invalid PPTX file: the main part is not a presentation',
    });
    assert.deepEqual(await readdir(outputDir), []);
  });
});

test('hand-broken decks that the reference reads are read the same way', async () => {
  // The reference gives exactly the committed basic-shapes units and elements
  // for both decks: `1in` is 914400 EMU, and a second layout relationship
  // does not matter on a slide with no placeholder.
  const readCases: { name: string; edits: PartEdits }[] = [
    {
      name: 'a position written as a universal measure (1in)',
      edits: { [BASIC_SHAPES_SLIDE_2]: (xml) => xml.replace('<a:off x="914400"', '<a:off x="1in"') },
    },
    {
      name: 'two layout relationships on a slide with no placeholder',
      edits: {
        [SLIDE_2_RELS]: withRelationship(
          `<Relationship Id="rId9" Type="${RELATIONSHIP_TYPE}/slideLayout" Target="../slideLayouts/slideLayout2.xml"/>`,
        ),
      },
    },
  ];
  const reference = (await readReferenceDeckJson('basic-shapes')) as { units: unknown; elements: unknown };
  for (const readCase of readCases) {
    const built = asJson(await build(await editedBasicShapes(readCase.edits), 'edited.pptx')) as typeof reference;
    assert.deepEqual(built.units, reference.units, readCase.name);
    assert.deepEqual(built.elements, reference.elements, readCase.name);
  }
});

// --- skipped shapes ----------------------------------------------------------------

const INK_SHAPE = '<p:contentPart r:id="rId2"/>';
const INK_SKIPPED_SHAPE = {
  slide: 1,
  shape_index: 2,
  code: 'unsupported_content',
  reason: 'slide 1 shape 2: ink (p:contentPart) is not supported',
};
const PICTURE_SHAPE_WITH_IMAGE = (shapeId: number): string =>
  `<p:pic><p:nvPicPr><p:cNvPr id="${shapeId}" name="Picture ${shapeId}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>` +
  '<p:blipFill><a:blip r:embed="rId2"/></p:blipFill>' +
  '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm></p:spPr></p:pic>';
// The same picture with a linked image instead of an embedded one.
const pictureWithLinkedImage = (shapeId: number): string => PICTURE_SHAPE_WITH_IMAGE(shapeId).replace('r:embed=', 'r:link=');

function textBoxShape(shapeId: number, text: string): string {
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${shapeId}" name="TextBox ${shapeId}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="914400" cy="914400"/></a:xfrm>${TEXT_BOX_GEOMETRY}</p:spPr>` +
    `<p:txBody><a:bodyPr/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`
  );
}

// Swaps everything after a slide's `p:grpSpPr` for `shapesXml`.
function withShapes(shapesXml: string): (slideXml: string) => string {
  return (slideXml) => slideXml.replace(/(<p:grpSpPr\/>).*(<\/p:spTree>)/s, `$1${shapesXml}$2`);
}

test('a shape that cannot be read is skipped and recorded', async () => {
  // Slide 1: text box, ink, text box. Slides 2 and 3 are emptied so only slide 1 has elements.
  const bytes = await editedBasicShapes({
    [SLIDE_1]: withShapes(textBoxShape(2, 'first') + INK_SHAPE + textBoxShape(4, 'third')),
    [BASIC_SHAPES_SLIDE_2]: withShapes(''),
    'ppt/slides/slide3.xml': withShapes(''),
  });
  const built = await build(bytes, 'edited.pptx');

  assert.deepEqual(Object.keys(built.deck.elements), ['el_1_1', 'el_1_3']);
  // The skipped shape still counts: the third shape keeps its z_order.
  assert.equal(built.deck.elements['el_1_3']?.z_order, 2);
  assert.deepEqual(skippedShapes(built.deck), [INK_SKIPPED_SHAPE]);
  assert.deepEqual(built.deck.units[0]?.element_ids, ['el_1_1', 'el_1_3']);
});

test('the text of a skipped p:sp shape still goes into text_context', async () => {
  // A text box that python-pptx cannot classify (no geometry, no txBox flag).
  const unclassifiableTextBox = textBoxShape(2, 'kept in context').replace(TEXT_BOX_GEOMETRY, '').replace(' txBox="1"', '');
  const bytes = await editedBasicShapes({ [BASIC_SHAPES_SLIDE_2]: withShapes(unclassifiableTextBox) });
  const built = await build(bytes, 'edited.pptx');

  assert.deepEqual(built.deck.units[1]?.element_ids, []);
  assert.equal(built.deck.units[1]?.text_context, 'kept in context');
  assert.equal(skippedShapes(built.deck)[0]?.code, 'unsupported_content');
});

test('a deck with nothing skipped has no skipped_shapes key', async () => {
  const built = await build(await readFixtureDeck('basic-shapes'), 'basic-shapes.pptx');
  assert.equal('skipped_shapes' in built.deck.source, false);
  assert.deepEqual(skippedShapes(built.deck), []);
});

test('a deck with skipped shapes still parses and round-trips as a Deck', async () => {
  const bytes = await editedBasicShapes({ [SLIDE_1]: withShapes(textBoxShape(2, 'first') + INK_SHAPE) });
  const built = await build(bytes, 'edited.pptx');
  const deckJson = asJson(built);
  assert.deepEqual(JSON.parse(JSON.stringify(parseDeck(deckJson))), deckJson);
  assert.deepEqual(skippedShapes(parseDeck(deckJson)), [INK_SKIPPED_SHAPE]);
});

test('shapes skipped on several slides are listed in slide then shape order', async () => {
  const bytes = await editedBasicShapes({
    [SLIDE_1]: withShapes(INK_SHAPE + textBoxShape(3, 'kept') + INK_SHAPE),
    [BASIC_SHAPES_SLIDE_2]: withShapes(textBoxShape(2, 'kept') + INK_SHAPE),
  });
  const built = await build(bytes, 'edited.pptx');
  assert.deepEqual(
    skippedShapes(built.deck).map((shape) => [shape.slide, shape.shape_index]),
    [
      [1, 1],
      [1, 3],
      [2, 2],
    ],
  );
});

test('a skipped picture writes no file', async () => {
  // Slide 2: a picture with a linked image (skipped), then a good picture.
  // The picture's bytes are queued only after every check passes, so the
  // skipped one queues nothing.
  const bytes = await editedBasicShapes({
    [BASIC_SHAPES_SLIDE_2]: withShapes(pictureWithLinkedImage(2) + PICTURE_SHAPE_WITH_IMAGE(3)),
  });
  await withOutputDir(async (outputDir) => {
    const built = await buildDeck(bytes, 'edited.pptx', { outputDir });
    const slide2ElementIds = Object.keys(built.deck.elements).filter((id) => id.startsWith('el_2_'));
    assert.deepEqual(slide2ElementIds, ['el_2_2']);
    assert.equal(skippedShapes(built.deck)[0]?.code, 'unembedded_picture');
    assert.equal((await readdir(join(outputDir, 'assets'))).length, 1);
  });

  // Only the skipped picture: nothing at all is written.
  const onlySkipped = await editedBasicShapes({ [BASIC_SHAPES_SLIDE_2]: withShapes(pictureWithLinkedImage(2)) });
  await withOutputDir(async (outputDir) => {
    await buildDeck(onlySkipped, 'edited.pptx', { outputDir });
    assert.deepEqual(await readdir(outputDir), []);
  });
});

const CHART_1 = 'ppt/charts/chart1.xml';
const CHART_2 = 'ppt/charts/chart2.xml';
const FIRST_CATEGORY_COUNT = /(<c:cat>.*?<c:ptCount val=")\d+(")/;

function declareCategoryCount(count: number): (xml: string) => string {
  return (xml) => xml.replace(FIRST_CATEGORY_COUNT, `$1${count}$2`);
}

test('a skipped chart does not count toward the deck-wide point limit', async () => {
  // Chart 1 declares 600000 points. Chart 2 would declare 600000 more, which
  // is over the deck limit, but its line chart has a grouping python-pptx has
  // no name for, so it is skipped before it can be counted.
  const charts = await readFixtureDeck('charts');
  const largeChart = await withPartText(charts, CHART_1, declareCategoryCount(600000));
  const largeAndBrokenChart = await withPartText(largeChart, CHART_2, (xml) =>
    declareCategoryCount(600000)(xml).replace('<c:grouping val="standard"/>', '<c:grouping val="bogus"/>'),
  );

  const built = await build(largeAndBrokenChart, 'edited.pptx');
  const skipped = skippedShapes(built.deck);
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0]?.code, 'unsupported_chart');
  assert.equal(skipped[0]?.slide, 2);
});

test('a chart over the point limit still refuses the whole deck', async () => {
  const charts = await readFixtureDeck('charts');
  const tooLargeChart = await withPartText(charts, CHART_1, declareCategoryCount(2_000_000));
  await assertDeckFails(tooLargeChart, 'too_large', /more than 1,048,576/);
});
