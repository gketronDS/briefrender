// Formulas as notebooks write them (LaTeX) in a form that people can read in one line of text:
// '\beta X_i^2' becomes 'β X_i²'. This knows the common signs. A formula with anything else in it
// is not guessed at.

// Only signs that the slides' fonts can draw.
const GREEK =
  'alpha α beta β gamma γ delta δ epsilon ε varepsilon ε zeta ζ eta η theta θ iota ι kappa κ lambda λ mu μ nu ν xi ξ pi π rho ρ sigma σ tau τ upsilon υ phi φ varphi φ chi χ psi ψ omega ω '
  + 'Gamma Γ Delta Δ Theta Θ Lambda Λ Xi Ξ Pi Π Sigma Σ Phi Φ Psi Ψ Omega Ω';
const OPERATORS =
  'sum ∑ prod ∏ int ∫ partial ∂ infty ∞ approx ≈ neq ≠ ne ≠ leq ≤ le ≤ geq ≥ ge ≥ pm ± cdot · times × div ÷ to → rightarrow → leftarrow ← equiv ≡ cap ∩ prime ′ sim ~ mid | vert | dots … ldots … cdots … ell l lt < gt >';
const NAMES = 'log ln exp min max arg sin cos tan lim sup inf Pr det dim';

export const SIGNS: ReadonlyMap<string, string> = new Map([
  ...pairsOf(`${GREEK} ${OPERATORS}`),
  ...NAMES.split(' ').map((name) => [name, name] as const),
  ['in', 'in'],
  ['forall', 'for all'],
  ['propto', 'proportional to'],
]);

function pairsOf(list: string): (readonly [string, string])[] {
  const words = list.split(' ');
  return words.flatMap((word, index) => (index % 2 === 0 ? [[word, words[index + 1] ?? ''] as const] : []));
}

// A longer formula cannot be read on a slide anyway; it also bounds the work below.
const MAX_FORMULA_CHARACTERS = 1_000;
const MAX_NESTING = 20;

const COMMENT_OR_SPACING = /\\[,;:!> ]|\\q?quad(?![A-Za-z])|\\\\|[&~]|\\(?:begin|end)\{[A-Za-z]+\*?\}/g;
const SIZE_COMMAND = /\\(?:left|right|[bB]igg?[lr]?|displaystyle|limits|nonumber)(?![A-Za-z])\.?/g;
// Commands that only choose a kind of letter.
const FONT = 'text|textbf|textit|textrm|mathrm|mathbf|mathbb|mathcal|mathit|operatorname|boldsymbol|bm';
const FONT_WITH_GROUP = new RegExp(`\\\\(?:${FONT})\\*?\\s*\\{([^{}]*)\\}`, 'g');
const FONT_ALONE = new RegExp(`\\\\(?:${FONT})(?![A-Za-z])\\*?\\s*`, 'g');
const FRACTION = /\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g;
const ROOT = /\\sqrt\s*\{([^{}]*)\}/g;
const ACCENT = /\\(?:wide)?(hat|bar|tilde|vec)\s*\{([^{}]*)\}/g;
const OVERLINE = /\\overline\s*\{([^{}]*)\}/g;
const ACCENT_ON_LETTER = /\\(hat|bar|tilde|vec)\s+([A-Za-z])/g;
const SCRIPT = /([_^])\{([^{}]*)\}/g;
const GROUP = /\{([^{}]*)\}/g;

// Null when the formula has something in it that is not known.
export function plainMath(formula: string): string | null {
  if (formula.length > MAX_FORMULA_CHARACTERS) {
    return null;
  }
  // '\{' shows a brace, while '{' only groups; a sign that no text has holds its place.
  let text = formula.replace(/\\\{/g, '\ue002').replace(/\\\}/g, '\ue003').replace(/\\([%$#_])/g, '$1');
  text = text.replace(COMMENT_OR_SPACING, ' ').replace(SIZE_COMMAND, '');
  text = text.replace(/\\([A-Za-z]+)/g, (command, name: string) => SIGNS.get(name) ?? command);

  // From the inside out: each round replaces the groups that hold no other group.
  for (let round = 0; round < MAX_NESTING; round += 1) {
    const before = text;
    text = text
      .replace(FONT_WITH_GROUP, '$1')
      .replace(ACCENT_ON_LETTER, '$1($2)')
      .replace(ACCENT, (_match, name: string, inner: string) => `${name}(${inner.trim()})`)
      .replace(OVERLINE, (_match, inner: string) => `bar(${inner.trim()})`)
      .replace(ROOT, (_match, inner: string) => `√(${inner.trim()})`)
      .replace(FRACTION, (_match, above: string, below: string) => `${inBrackets(above)}/${inBrackets(below)}`)
      .replace(SCRIPT, (_match, sign: string, inner: string) => `${sign}${inBrackets(inner)}`);
    if (text === before) {
      break;
    }
  }
  text = text.replace(FONT_ALONE, '');
  if (!text.includes('\\')) {
    text = text.replace(GROUP, '$1');
  }
  if (/[\\{}]/.test(text)) {
    return null;
  }
  text = text.replace(/\^([23])(?!\d)/g, (_match, digit: string) => (digit === '2' ? '²' : '³'));
  text = text.replaceAll('\ue002', '{').replaceAll('\ue003', '}');
  return text.split(/\s+/).filter((word) => word !== '').join(' ');
}

// What a fraction or an index holds needs brackets once it is more than one name or number.
function inBrackets(inner: string): string {
  const text = inner.trim();
  return /[\s+\-−*/=,]/.test(text) ? `(${text})` : text;
}
