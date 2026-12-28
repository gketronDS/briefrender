import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainWords } from './plain-words.ts';

test('marks around words go and the words stay', () => {
  const cases = [
    ['Kiln is an **open source [oven](https://example.com/a_(b))** for `pots`.', 'Kiln is an open source oven for pots.'],
    ['**Bold with *more* inside**, __strong__, _soft_ and ~~gone~~', 'Bold with more inside, strong, soft and gone'],
    ['See [the `fire` page][docs] or <https://example.com>.', 'See the fire page or https://example.com.'],
    ['> [!TIP]\n> Fire **it\n> twice**.', '\nFire it\ntwice.'],
    ['- **Oven**: hot\n- [Shelf](shelf.md "a title"): cold', '- Oven: hot\n- Shelf: cold'],
    ['![logo](logo.png) Kiln', ' Kiln'],
    ['<b>Kiln</b> fires<br>pots', 'Kiln fires pots'],
  ];
  for (const [markdown, words] of cases) {
    assert.equal(plainWords(markdown ?? ''), words);
  }
});

test('signs that are no marks stay, and so does everything in code or behind a backslash', () => {
  for (const text of ['2 * 3 * 4 = 24', 'max_scene_count and a_b_', 'Promise<string> or <owner>', '* one\n* two', '- a*\n- *b', 'array[0] (first)', 'at < 5 and > 3', 'one ` alone']) {
    assert.equal(plainWords(text), text);
  }
  assert.equal(plainWords('`src/**/*.ts`, ``a`b`` and `[x](y)`, \\*not soft\\*'), 'src/**/*.ts, a`b and [x](y), *not soft*');
});

test('a text made to be slow is read in a moment', () => {
  const started = performance.now();
  for (const piece of ['`', '*a ', '**', '_a ', '[', '[](', '![', '((', '<a ', '~~a', '\\', '> ', '` `` ', '*a\n']) {
    plainWords(piece.repeat(4_000 / piece.length));
  }
  assert.ok(performance.now() - started < 1_000);
});
