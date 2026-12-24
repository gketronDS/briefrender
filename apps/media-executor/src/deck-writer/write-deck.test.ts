// The round trip: a brief becomes a .pptx, and the existing decompose step reads it back.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readBrief } from '../../../../packages/contracts/src/brief.ts';
import type { Brief } from '../../../../packages/contracts/src/brief.ts';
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

test('a brand name with markup in it stays text', async () => {
  const { written } = await write('week-of-pull-requests', { ...DEFAULT_BRAND, name: '"/><x a=\'&' });
  const { parts } = await openPptxPackage(written.pptx);
  assert.match(Buffer.from(parts.get('ppt/theme/theme1.xml') as Uint8Array).toString(), /name="&quot;\/&gt;&lt;x a='&amp;"/);
});
