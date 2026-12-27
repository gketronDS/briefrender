import assert from 'node:assert/strict';
import { test } from 'node:test';
import { faceOf, TEXT_STYLES } from '../../../../packages/render/src/slide/layout.ts';
import { undrawableCharacters } from '../../../../packages/render/src/slide/text-fit.ts';
import { plainMath, SIGNS } from './math-text.ts';

test('common formulas become readable text', () => {
  assert.equal(plainMath('y_i = \\beta X_i + \\tau D_i + \\varepsilon_{it}'), 'y_i = β X_i + τ D_i + ε_it');
  assert.equal(plainMath('\\frac{1}{n} \\sum_{i=1}^{n} (x_i - \\bar{x})^2'), '1/n ∑_(i=1)^n (x_i - bar(x))²');
  assert.equal(plainMath('\\hat{\\beta} \\sim \\mathcal{N}\\left(0, \\sigma^{2}\\right)'), 'hat(β) ~ N(0, σ²)');
  assert.equal(plainMath('\\frac{a + b}{\\sqrt{c}} \\quad \\text{if } a \\geq 0 \\\\'), '(a + b)/√(c) if a ≥ 0');
  assert.equal(plainMath('\\mathbb E [Y | X] \\neq \\log(x)'), 'E [Y | X] ≠ log(x)');
});

test('a formula with a command that is not known is not guessed at', () => {
  assert.equal(plainMath('\\foo{x}'), null);
  assert.equal(plainMath('\\frac{a}{b'), null);
});

test('the font can draw every sign that is put in', () => {
  const signs = [...SIGNS.values()].join('');
  for (const style of [TEXT_STYLES.body, TEXT_STYLES.heading, TEXT_STYLES.title]) {
    assert.deepEqual(undrawableCharacters(signs, faceOf(style, 'Liberation Sans')), []);
  }
});

test('hostile formulas take no noticeable time', () => {
  const start = performance.now();
  for (const text of ['\\frac{'.repeat(50_000), '{'.repeat(200_000), '\\'.repeat(200_000), '^{'.repeat(100_000), `${'\\frac{'.repeat(5_000)}x${'}{1}'.repeat(5_000)}`]) {
    plainMath(text);
  }
  assert.ok(performance.now() - start < 2_000);
});
