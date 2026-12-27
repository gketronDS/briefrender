// The round trip: a brief becomes a .pptx, and the existing decompose step reads it back.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readBrief } from '../../../../packages/contracts/src/brief.ts';
import type { Brief } from '../../../../packages/contracts/src/brief.ts';
import type { Deck, VisualElement } from '../../../../packages/contracts/src/deck.ts';
import { decomposePptx } from '../decompose-pptx.ts';
import { allChildElements, parseXmlBytes } from '../pptx/xml.ts';
import { openPptxPackage } from '../pptx/zip.ts';
import { DEFAULT_BRAND, loadBrand } from './brand.ts';
import type { Brand } from './brand.ts';
import { linkFactsToDeck } from './deck-facts.ts';
import { CONTENT_BOTTOM, LOGO_BOX } from './layout.ts';
import type { Box } from './layout.ts';
import { decodePng, pngOf } from '../testing/png.ts';
import type { Pixels } from '../testing/png.ts';
import { writeDeck } from './write-deck.ts';
import type { WrittenDeck } from './write-deck.ts';

const SAMPLES = fileURLToPath(new URL('./samples/', import.meta.url));
const scratch = await mkdtemp(join(tmpdir(), 'write-deck-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

async function sampleBrief(name: string): Promise<{ brief: Brief; bytes: Uint8Array }> {
  const bytes = new Uint8Array(await readFile(join(SAMPLES, `${name}.brief.json`)));
  const reading = readBrief(bytes);
  assert.ok(reading.status === 'valid', JSON.stringify(reading));
  return { brief: reading.brief, bytes };
}

async function nightShiftBrand(): Promise<Brand> {
  const loaded = await loadBrand(join(SAMPLES, 'night-shift.brand.json'));
  assert.ok(loaded.status === 'loaded');
  return { ...loaded.brand, logo: { png: pngOf(300, 90), widthPx: 300, heightPx: 90 } };
}

async function write(name: string, brand: Brand): Promise<{ brief: Brief; written: WrittenDeck }> {
  const { brief, bytes } = await sampleBrief(name);
  const written = writeDeck({ brief, briefBytes: bytes, brand });
  assert.ok(written.status === 'written', JSON.stringify(written));
  return { brief, written };
}

// Every text of a slide that is shown, in the order the deck should hold it.
function expectedTexts(brief: Brief, index: number): string[] {
  const slide = brief.slides[index];
  assert.ok(slide !== undefined);
  const kicker = 'kicker' in slide && slide.kicker !== undefined ? [slide.kicker] : [];
  const texts = [...kicker, slide.heading];
  if (slide.kind === 'title' && index === 0 && brief.subtitle !== undefined) texts.push(brief.subtitle);
  if (slide.kind === 'points' || slide.kind === 'closing') texts.push(...(slide.points ?? []).map((point) => point.text));
  if (slide.kind === 'chart') {
    if (slide.chart.unit !== undefined) texts.push(slide.chart.unit);
    slide.chart.values.forEach((value, column) => texts.push(String(value), slide.chart.categories[column] as string));
  }
  if (slide.kind === 'code') {
    if (slide.code.language !== undefined) texts.push(slide.code.language);
    texts.push(slide.code.text);
  }
  return texts;
}

function elementsOf(deck: Deck, unitIndex: number): VisualElement[] {
  return (deck.units[unitIndex]?.element_ids ?? []).map((id) => deck.elements[id] as VisualElement);
}

const PICTURE = { width: 1920, height: 1080 };
// The side bearing of a glyph may reach a few pixels past its box; a second line of text cannot.
const TOLERANCE_PX = 4;

interface PixelBox { left: number; top: number; right: number; bottom: number }

// One point is two pixels.
function pixelBox(box: Box): PixelBox {
  return {
    left: box.x * 2 - TOLERANCE_PX,
    top: box.y * 2 - TOLERANCE_PX,
    right: (box.x + box.width) * 2 + TOLERANCE_PX,
    bottom: (box.y + box.height) * 2 + TOLERANCE_PX,
  };
}

// Counts pixels that are not the background colour and lie in none of the boxes.
function strayPixels(picture: Pixels, background: string, boxes: PixelBox[]): number {
  const [red, green, blue] = [1, 3, 5].map((at) => Number.parseInt(background.slice(at, at + 2), 16));
  let stray = 0;
  for (let y = 0; y < picture.height; y += 1) {
    const boxesOnRow = boxes.filter((box) => y >= box.top && y < box.bottom);
    for (let x = 0; x < picture.width; x += 1) {
      const at = (y * picture.width + x) * 3;
      const isBackground = picture.rgb[at] === red && picture.rgb[at + 1] === green && picture.rgb[at + 2] === blue;
      if (!isBackground && !boxesOnRow.some((box) => x >= box.left && x < box.right)) {
        stray += 1;
      }
    }
  }
  return stray;
}

const ROUND_TRIPS = [
  { sample: 'week-of-pull-requests', brandName: 'default' },
  { sample: 'every-slide-kind', brandName: 'default' },
  { sample: 'every-slide-kind', brandName: 'night-shift' },
];

for (const { sample, brandName } of ROUND_TRIPS) {
  test(`round trip: ${sample} with the ${brandName} brand`, async () => {
    const brand = brandName === 'default' ? DEFAULT_BRAND : await nightShiftBrand();
    const { brief, written } = await write(sample, brand);
    const outputDir = join(scratch, `${sample}-${brandName}`);
    const { deck, slideImages } = await decomposePptx(written.pptx, 'deck.pptx', { outputDir });

    // One unit per slide, in order; one element per text, holding exactly the brief's text.
    assert.equal(deck.units.length, brief.slides.length);
    assert.equal(deck.source.skipped_shapes, undefined);
    for (const index of brief.slides.keys()) {
      const elements = elementsOf(deck, index);
      assert.deepEqual(elements.map((element) => element.kind), Array(elements.length).fill('text'));
      assert.deepEqual(elements.map((element) => element.text), expectedTexts(brief, index));
    }

    // Every element has its facts.
    const linked = linkFactsToDeck(deck, written.facts);
    assert.ok(linked.status === 'linked', JSON.stringify(linked));
    assert.deepEqual([...linked.factIdsByElementId.keys()].sort(), Object.keys(deck.elements).sort());

    // The pictures: the right size, nothing outside the shapes' boxes, and nothing at all in
    // the part below the content, where the video draws captions.
    assert.ok(slideImages.status === 'rendered', JSON.stringify(slideImages));
    assert.deepEqual([slideImages.widthPx, slideImages.heightPx], [PICTURE.width, PICTURE.height]);
    for (const [index, image] of slideImages.images.entries()) {
      const picture = decodePng(await readFile(join(outputDir, image.path as string)));
      const shapes = written.slides[index];
      assert.ok(shapes !== undefined);
      const boxes = shapes.map((shape) => pixelBox(shape.box));
      if (brand.logo !== null) {
        boxes.push(pixelBox(LOGO_BOX));
        const logoCornerPixel = (100 * PICTURE.width + 1800) * 3;
        assert.equal(picture.rgb[logoCornerPixel], 0x40, `slide ${index + 1} shows the logo at the top right`);
      }
      assert.equal(strayPixels(picture, brand.colors.background, boxes), 0, `slide ${index + 1}: pixels outside every box`);
      const captionAreaTop = CONTENT_BOTTOM * 2;
      const captionAreaPixels = picture.rgb.subarray(captionAreaTop * PICTURE.width * 3);
      const captionArea = { ...picture, rgb: captionAreaPixels, height: PICTURE.height - captionAreaTop };
      assert.equal(strayPixels(captionArea, brand.colors.background, []), 0, `slide ${index + 1}: pixels in the caption area`);
    }
  });
}

test('the same brief and brand give byte-identical files', async () => {
  const brand = await nightShiftBrand();
  const first = await write('week-of-pull-requests', brand);
  const second = await write('week-of-pull-requests', brand);
  assert.deepEqual(first.written.pptx, second.written.pptx);
  assert.deepEqual(first.written.facts, second.written.facts);
  const other = await write('week-of-pull-requests', DEFAULT_BRAND);
  assert.notDeepEqual(first.written.pptx, other.written.pptx);
});

test('the package holds one theme, one master, one layout and at most one picture', async () => {
  const { written } = await write('every-slide-kind', await nightShiftBrand());
  const names = [...(await openPptxPackage(written.pptx)).parts.keys()];
  assert.equal(names[0], '[Content_Types].xml');
  for (const folder of ['ppt/theme/', 'ppt/slideMasters/slideMaster', 'ppt/slideLayouts/slideLayout', 'ppt/media/']) {
    assert.equal(names.filter((name) => name.startsWith(folder)).length, 1, folder);
  }
});

test('the document properties are in the namespaces of the Open Packaging standard', async () => {
  const { brief, written } = await write('week-of-pull-requests', DEFAULT_BRAND);
  const { parts } = await openPptxPackage(written.pptx);
  const root = parseXmlBytes(parts.get('docProps/core.xml') as Uint8Array, 'docProps/core.xml').documentElement;
  assert.ok(root !== null);
  // The namespace, not the relationship type of the same name (which has '/relationships' in it).
  const coreProperties = 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties';
  const dublinCore = 'http://purl.org/dc/elements/1.1/';
  const dublinCoreTerms = 'http://purl.org/dc/terms/';
  assert.deepEqual([root.namespaceURI, root.localName], [coreProperties, 'coreProperties']);
  const properties = allChildElements(root).map((element) => [element.namespaceURI, element.localName, element.textContent]);
  assert.deepEqual(properties, [
    [dublinCore, 'title', brief.title],
    [dublinCore, 'subject', brief.subtitle],
    [dublinCore, 'creator', 'briefrender'],
    [dublinCoreTerms, 'created', '1980-01-01T00:00:00Z'],
    [dublinCoreTerms, 'modified', '1980-01-01T00:00:00Z'],
  ]);
});

test('a brand name with markup in it stays text', async () => {
  const { written } = await write('week-of-pull-requests', { ...DEFAULT_BRAND, name: '"/><x a=\'&' });
  const { parts } = await openPptxPackage(written.pptx);
  assert.match(Buffer.from(parts.get('ppt/theme/theme1.xml') as Uint8Array).toString(), /name="&quot;\/&gt;&lt;x a='&amp;"/);
});

test('twenty slides of the longest text are written, and read back as twenty units', async () => {
  const { brief, bytes } = await sampleBrief('every-slide-kind');
  const fullest = brief.slides[1] as Brief['slides'][number];
  const longBrief = { ...brief, slides: Array(20).fill(fullest) as Brief['slides'] };
  const written = writeDeck({ brief: longBrief, briefBytes: bytes, brand: DEFAULT_BRAND });
  assert.ok(written.status === 'written');
  const { deck } = await decomposePptx(written.pptx, 'deck.pptx', { outputDir: scratch, renderSlideImages: false });
  assert.equal(deck.units.length, 20);
  assert.equal(Object.keys(deck.elements).length, 100);
});
