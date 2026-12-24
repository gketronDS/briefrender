import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clipped, printableJson, printableLine, quoted } from './printable-text.ts';

// Characters nobody sees: a zero-width space and joiner, a word joiner, a soft hyphen, a
// Mongolian vowel separator, a variation selector, a Hangul filler, a direction mark and a tag
// letter (outside the first 65,536 characters, so two UTF-16 units).
const INVISIBLE = ['\u200b', '\u200d', '\u2060', '\u00ad', '\u180e', '\ufe0f', '\u3164', '\u202e', '\u{e0041}'];

test('invisible characters are written as escapes', () => {
  for (const character of INVISIBLE) {
    const text = `a${character}b`;
    for (const printed of [printableJson(text), quoted(text), `"${printableLine(text)}"`]) {
      assert.match(printed, /^"a(\\u[0-9a-f]{4}){1,2}b"$/);
      assert.equal(JSON.parse(printed), text, 'the escape still means the same character');
    }
  }
  assert.equal(quoted('\u{e0041}'), '"\\udb40\\udc41"');
});

test('ordinary text is printed as it is', () => {
  for (const text of ['Résultats trimestriels — 2026', '四半期', 'שלום', 'नमस्ते', '😀']) {
    assert.equal(quoted(text), `"${text}"`);
  }
});

test('text is cut by characters, and the cut is shown', () => {
  assert.equal(clipped('😀😀😀', 2), '😀😀…');
  assert.equal(clipped('😀😀', 2), '😀😀');
});
