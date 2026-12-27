import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseDeck } from '../../../../packages/contracts/src/deck.ts';
import { citableElementIds, sourceGaps } from '../../../../packages/contracts/src/source-gaps.ts';
import { DeckReadError } from '../errors.ts';
import { readPngSize } from '../slide-images.ts';
import { pdfBytes } from '../testing/pdf.ts';
import type { TestPage } from '../testing/pdf.ts';
import { decomposePdf } from './decompose-pdf.ts';
import type { DecomposePdfOptions } from './decompose-pdf.ts';

async function withOutputDir(run: (outputDir: string) => Promise<void>): Promise<void> {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-pdf-test-'));
  try {
    await run(join(folder, 'out'));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

const TWO_PAGES: TestPage[] = [
  { texts: [{ text: 'Sales rose by 12% in May', x: 100, y: 700, size: 24 }, { text: '1', x: 300, y: 20 }] },
  {},
];

test('each page becomes a part with its picture and its texts; a page with no text is named', async () => {
  await withOutputDir(async (outputDir) => {
    const { deck, slideImages } = await decomposePdf(pdfBytes(TWO_PAGES), 'report.pdf', { outputDir });
    assert.deepEqual(parseDeck(JSON.parse(JSON.stringify(deck))), deck);
    assert.equal(deck.source.format, 'pdf');
    assert.deepEqual(deck.units.map((unit) => [unit.id, unit.kind, unit.element_ids]), [['unit_1', 'page', ['el_1_1']], ['unit_2', 'page', []]]);

    const element = deck.elements.el_1_1;
    assert.equal(element?.text, 'Sales rose by 12% in May');
    assert.deepEqual(element?.source_ref, { page: 1 });
    // 100 points from the left of 612; the letters stand on 700 of 792, so just below the top.
    assert.ok(Math.abs((element?.bbox.x ?? 0) - 100 / 612) < 0.01);
    assert.ok((element?.bbox.y ?? 1) > 0.05 && (element?.bbox.y ?? 1) < 0.12);
    assert.deepEqual(citableElementIds(deck), ['el_1_1']);
    assert.equal(deck.units[0]?.text_context, 'Sales rose by 12% in May');
    assert.deepEqual(sourceGaps(deck).map((gap) => `${gap.place}: ${gap.code}`), ['page 2: page_without_text']);

    assert.equal(slideImages.status, 'rendered');
    const picture = await readFile(join(outputDir, deck.units[0]?.background?.path ?? ''));
    assert.deepEqual(readPngSize(picture), { width: 1484, height: 1920 });
  });
});

test('turned and cropped pages keep their texts in the right place', async () => {
  await withOutputDir(async (outputDir) => {
    const texts = [{ text: 'Corner', x: 10, y: 770 }];
    const { deck } = await decomposePdf(
      pdfBytes([{ texts, more: '/Rotate 90' }, { texts, more: '/CropBox [0 692 100 792]' }]),
      'turned.pdf',
      { outputDir, renderSlideImages: false },
    );
    // Turned clockwise, the top left corner is at the top right.
    const turned = deck.elements.el_1_1?.bbox;
    assert.ok(turned !== undefined && turned.x > 0.9 && turned.y < 0.05, JSON.stringify(turned));
    const cropped = deck.elements.el_2_1?.bbox;
    assert.ok(cropped !== undefined && Math.abs(cropped.x - 0.1) < 0.01 && cropped.y < 0.2, JSON.stringify(cropped));
  });
});

test('without pictures no file is written and the pages have none', async () => {
  await withOutputDir(async (outputDir) => {
    const { deck, slideImages } = await decomposePdf(pdfBytes(TWO_PAGES), 'a.pdf', { outputDir, renderSlideImages: false });
    assert.deepEqual(slideImages, { status: 'skipped' });
    assert.deepEqual(deck.units.map((unit) => unit.background), [null, null]);
    assert.equal(existsSync(outputDir), false);
  });
});

async function refusal(bytes: Uint8Array, more: Partial<DecomposePdfOptions> = {}): Promise<DeckReadError> {
  let refused: unknown;
  const temporaryFolders = async (): Promise<string[]> => (await readdir(tmpdir())).filter((name) => name.startsWith('briefrender-pdf-work-'));
  const before = await temporaryFolders();
  await withOutputDir(async (outputDir) => {
    refused = await decomposePdf(bytes, 'a.pdf', { outputDir, ...more }).then(() => null, (error: unknown) => error);
    assert.equal(existsSync(outputDir), false, 'a refused file left output');
  });
  assert.deepEqual(await temporaryFolders(), before, 'a temporary folder was left');
  assert.ok(refused instanceof DeckReadError, String(refused));
  return refused;
}

test('a damaged file is refused in plain words', async () => {
  const error = await refusal(new TextEncoder().encode('%PDF-1.7\n'));
  assert.equal(error.code, 'invalid_pdf');
  assert.match(error.message, /damaged/);
});

test('too many pages are refused before their text is read', async () => {
  const error = await refusal(pdfBytes(Array.from({ length: 201 }, () => ({}))), { tools: { pdftotext: 'no-such-program' } });
  assert.equal(error.code, 'too_large');
  assert.match(error.message, /201 pages/);
});

test('a missing program is named, and how to get it', async () => {
  for (const tool of ['pdfinfo', 'pdftotext', 'pdftoppm'] as const) {
    const error = await refusal(pdfBytes(TWO_PAGES), { tools: { [tool]: 'no-such-program' } });
    assert.equal(error.code, 'program_missing');
    assert.match(error.message, new RegExp(`${tool} was not found; install poppler`));
  }
});

test('a program that takes too long is stopped', async () => {
  assert.equal((await refusal(pdfBytes(TWO_PAGES), { tools: { timeoutMs: 1 } })).code, 'program_failed');
});

test('each page gets its own picture, also past page nine', async () => {
  await withOutputDir(async (outputDir) => {
    const pages = Array.from({ length: 11 }, (_, index) => ({ more: `/CropBox [0 0 ${100 + index * 10} 200]` }));
    const { deck } = await decomposePdf(pdfBytes(pages), 'a.pdf', { outputDir });
    const widths: number[] = [];
    for (const unit of deck.units) {
      widths.push(readPngSize(await readFile(join(outputDir, unit.background?.path ?? '')))?.width ?? 0);
    }
    assert.deepEqual(widths, widths.toSorted((one, other) => one - other));
    assert.equal(new Set(widths).size, 11);
  });
});
