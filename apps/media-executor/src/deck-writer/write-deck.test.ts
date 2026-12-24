// The round trip: a brief becomes a .pptx, and the existing decompose step reads it back.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readBrief } from '../../../../packages/contracts/src/brief.ts';
import type { Brief } from '../../../../packages/contracts/src/brief.ts';
import { decomposePptx } from '../decompose-pptx.ts';
import { openPptxPackage } from '../pptx/zip.ts';
import { DEFAULT_BRAND, loadBrand } from './brand.ts';
import type { Brand } from './brand.ts';
import { decodePng, pngOf } from './testing/png.ts';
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
