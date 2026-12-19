import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { sampleRenderManifest } from '../../contracts/src/testing/sample-render-manifest.ts';
import {
  CAPTION_FONT_PATH,
  describeCharacters,
  loadCaptionFontMetrics,
  manifestFontPin,
  textWidthEm,
  uncoveredCharacters,
  undrawnTextWidthEm,
} from './font-metrics.ts';

const INTER_SEMIBOLD_SHA256 = 'bd68706b7bf8b3c580ae57685a2116bb1704b3a9998309ccfec7cd486f8a593e';

test('the committed metrics belong to the committed font', async () => {
  const metrics = await loadCaptionFontMetrics();
  const fontBytes = await readFile(CAPTION_FONT_PATH);
  const fontSha256 = createHash('sha256').update(fontBytes).digest('hex');
  assert.equal(fontSha256, metrics.fontSha256);
  assert.equal(metrics.fontSha256, INTER_SEMIBOLD_SHA256);
});

test('metrics are Inter SemiBold at 2048 units per em', async () => {
  const metrics = await loadCaptionFontMetrics();
  assert.equal(metrics.unitsPerEm, 2048);
  assert.equal(metrics.ascender, 1984);
  assert.equal(metrics.descender, -494);
  assert.equal(metrics.advances.size, 2857);
});

test('textWidthEm sums advances', async () => {
  const metrics = await loadCaptionFontMetrics();
  assert.equal(textWidthEm('Revenue climbs steadily across the four', metrics), 19.30517578125);
});

test('an emoji and a CJK character are uncovered', async () => {
  const metrics = await loadCaptionFontMetrics();
  const uncovered = uncoveredCharacters('Up 😀 中 😀', metrics);
  assert.deepStrictEqual(uncovered, ['😀', '中']);
  assert.equal(describeCharacters(uncovered), 'U+1F600 😀, U+4E2D 中');
  assert.throws(() => textWidthEm('Up 😀', metrics), /cannot draw U\+1F600/);
});

test('a control character is uncovered', async () => {
  const metrics = await loadCaptionFontMetrics();
  const uncovered = uncoveredCharacters('a\u0007b', metrics);
  assert.deepStrictEqual(uncovered, ['\u0007']);
  assert.equal(describeCharacters(uncovered), 'U+0007');
});

test('text that is never drawn measures a missing character as one em', async () => {
  const metrics = await loadCaptionFontMetrics();
  assert.equal(undrawnTextWidthEm('Up 😀', metrics), textWidthEm('Up ', metrics) + 1);
});

test('manifestFontPin gives the sample manifest font', async () => {
  const metrics = await loadCaptionFontMetrics();
  assert.deepStrictEqual(manifestFontPin(metrics), sampleRenderManifest().font);
});
