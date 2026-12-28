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
  const signs = [...SIGNS.values()].join('').replace(/[\ue002\ue003]/g, '');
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

test('what belongs together stays together, and what does not stays apart', () => {
  assert.equal(plainMath('2\\frac{1}{2}'), '2 1/2');
  assert.equal(plainMath('\\log_{2}8 + 10^{6}5 + x_28'), 'log_2 8 + 10^6 5 + x_2 8');
  assert.equal(plainMath('x\\in\\mathbb{R}'), 'x in R');
  assert.equal(plainMath('a\\log b'), 'a log b');
  assert.equal(plainMath('\\begin{aligned} x &= 1 \\\\ y &= 2 \\end{aligned}'), 'x = 1; y = 2');
});

test('a formula laid out in rows and columns is not flattened', () => {
  assert.equal(plainMath('\\begin{pmatrix}1 & 2 \\\\ 3 & 4\\end{pmatrix}'), null);
  assert.equal(plainMath('\\begin{cases}0 & x<0\\\\1 & x>0\\end{cases}'), null);
});

test('more of what real notebooks use', () => {
  assert.equal(plainMath('\\hat \\mu = \\color{red}{\\frac 1 n} \\newline \\left\\lbrace a \\right\\rbrace'), 'hat(μ) = 1/n; { a }');
  assert.equal(plainMath('Y \\perp \\!\\!\\! \\perp D'), 'Y is independent of D');
  assert.equal(plainMath('\\underbrace{a + b}_{\\text{bias}}'), '(a + b) [bias]');
  assert.equal(plainMath('\\mathbb E \\Big[ \\bar Y \\Big] \\tag{1}'), 'E [ bar(Y) ]');
});

test('an index of several signs is never taken for another power', () => {
  assert.equal(plainMath('e^{2x}'), 'e^(2x)');
  assert.equal(plainMath('x^{2n} + 10^{2.5}'), 'x^(2n) + 10^(2.5)');
  assert.equal(plainMath('e^{x^{2}} + 10^{65}'), 'e^(x²) + 10^65');
  assert.equal(plainMath('e^\\alpha\\beta'), 'e^α β');
});

test('an index keeps its brackets with a space before it, or an index or bracket in it', () => {
  assert.equal(plainMath('z _ {1 - \\alpha / 2} x'), 'z_(1 - α / 2) x');
  assert.equal(plainMath('\\sum _ {i=1} ^ {n} a'), '∑_(i=1)^n a');
  assert.equal(plainMath('\\sum_{j=1}^{n_g} a'), '∑_(j=1)^(n_g) a');
  assert.equal(plainMath('\\int_{0}^{f(x)} (y)'), '∫_0^(f(x)) (y)');
  assert.equal(plainMath("x^{(1)} + x^{*} + x_{(a)b}"), 'x^(1) + x^* + x_((a)b)');
});

test('what is under a fraction keeps its brackets when it is a product', () => {
  assert.equal(plainMath('\\frac{1}{2n} + \\frac{1}{2\\sigma^2}'), '1/(2n) + 1/(2σ²)');
  assert.equal(plainMath('\\frac{2n}{3} + \\frac{a}{n_1} + \\frac{b}{f(x)}'), '2n/3 + a/n_1 + b/f(x)');
});
