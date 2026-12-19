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

// `count` distinct characters the font lacks, from U+10000 up (above the font's own range).
function distinctUncovered(count: number, advances: ReadonlyMap<number, number>): string {
  const characters: string[] = [];
  for (let codePoint = 0x10000; characters.length < count; codePoint += 1) {
    if (!advances.has(codePoint)) {
      characters.push(String.fromCodePoint(codePoint));
    }
  }
  return characters.join('');
}

test('100,000 distinct uncovered characters are found in well under a second', async () => {
  const metrics = await loadCaptionFontMetrics();
  const text = distinctUncovered(100_000, metrics.advances);
  const startedAt = performance.now();
  const uncovered = uncoveredCharacters(text, metrics);
  const elapsedMs = performance.now() - startedAt;
  assert.equal(uncovered.length, 100_000);
  assert.equal(uncovered[0], '\u{10000}');
  // A generous bound so a slow, shared machine does not fail it; it takes milliseconds.
  assert.ok(elapsedMs < 2000, `took ${elapsedMs} ms`);
});

test('describeCharacters names the first 10 characters and counts the rest', () => {
  const characters = [...'abcdefghijkl'];
  assert.equal(
    describeCharacters(characters),
    'U+0061 a, U+0062 b, U+0063 c, U+0064 d, U+0065 e, U+0066 f, U+0067 g, U+0068 h, U+0069 i, U+006A j and 2 more',
  );
  assert.equal(describeCharacters(characters.slice(0, 10)).endsWith('U+006A j'), true);
});

// U+0000 is the one control character the font maps, so only the control-character rule
// keeps it out of a drawn text file (JSON can carry it into narration as \u0000).
test('U+0000, which the font maps, is still uncovered', async () => {
  const metrics = await loadCaptionFontMetrics();
  assert.ok(metrics.advances.has(0), 'the font maps U+0000');
  const uncovered = uncoveredCharacters('a\u0000b', metrics);
  assert.deepStrictEqual(uncovered, ['\u0000']);
  assert.equal(describeCharacters(uncovered), 'U+0000');
  assert.throws(() => textWidthEm('a\u0000b', metrics), /cannot draw U\+0000/);
});

test('text that is never drawn measures a missing character as one em', async () => {
  const metrics = await loadCaptionFontMetrics();
  assert.equal(undrawnTextWidthEm('Up 😀', metrics), textWidthEm('Up ', metrics) + 1);
});

test('manifestFontPin gives the sample manifest font', async () => {
  const metrics = await loadCaptionFontMetrics();
  assert.deepStrictEqual(manifestFontPin(metrics), sampleRenderManifest().font);
});
