import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clipped, describeCharacter, printableJson, printableLine, printableSentence, quoted } from './printable-text.ts';
import { UNSAFE_CHARACTERS } from './testing/unsafe-characters.ts';

test('every character a terminal may act on or nobody can see is written as an escape', () => {
  for (const [name, character] of UNSAFE_CHARACTERS) {
    const text = `a${character}b`;
    for (const printed of [printableJson(text), quoted(text), `"${printableLine(text)}"`]) {
      assert.match(printed, /^"a(\\u[0-9a-f]{4}|\\[nrtbf]){1,2}b"$/, name);
      assert.equal(JSON.parse(printed), text, `${name}: the escape still means the same character`);
    }
    assert.match(printableSentence(text), /^a(\\u[0-9a-f]{4}){1,2}b$/, name);
  }
  assert.equal(quoted('\u{e0041}'), '"\\udb40\\udc41"');
});

test('a sentence keeps its quotes, and indented JSON keeps its line breaks', () => {
  assert.equal(printableSentence('Scene "a\\b" \u001b[2J\n'), 'Scene "a\\b" \\u001b[2J\\u000a');
  assert.equal(printableSentence('x'.repeat(100_000)), `${'x'.repeat(1_000)}…`);
  assert.equal(printableJson({ a: '\u202e\n' }, 2), '{\n  "a": "\\u202e\\n"\n}');
});

test('a character is named, and shown only when it draws something by itself', () => {
  assert.equal(describeCharacter('中'), 'U+4E2D 中');
  for (const hidden of ['\u200f', '\u0301', '\u3164', '\u001b']) {
    assert.match(describeCharacter(hidden), /^U\+[0-9A-F]{4}$/);
  }
});

test('ordinary text is printed as it is', () => {
  for (const text of ['Résultats trimestriels — 2026', '四半期', 'שלום', 'नमस्ते', '😀']) {
    assert.equal(quoted(text), `"${text}"`);
  }
});

test('text is cut by characters, and the cut is shown', () => {
  assert.equal(clipped('😀😀😀', 2), '😀😀…');
  assert.equal(clipped('😀😀', 2), '😀😀');
  assert.equal(quoted('x'.repeat(1_000_000)), `"${'x'.repeat(80)}…"`);
  assert.equal(printableLine('x'.repeat(200), { maxLength: 100 }), `${'x'.repeat(100)}…`);
});
