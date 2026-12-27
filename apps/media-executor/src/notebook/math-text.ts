// Formulas as notebooks write them (LaTeX) in a form that people can read in one line of text:
// '\beta X_i^2' becomes 'β X_i²'. This knows the common signs. A formula with anything else in it
// is not guessed at.

// Only signs that the slides' fonts can draw.
const GREEK =
  'alpha α beta β gamma γ delta δ epsilon ε varepsilon ε zeta ζ eta η theta θ iota ι kappa κ lambda λ mu μ nu ν xi ξ pi π rho ρ sigma σ tau τ upsilon υ phi φ varphi φ chi χ psi ψ omega ω '
  + 'Gamma Γ Delta Δ Theta Θ Lambda Λ Xi Ξ Pi Π Sigma Σ Phi Φ Psi Ψ Omega Ω';
const OPERATORS =
  'sum ∑ prod ∏ int ∫ partial ∂ infty ∞ approx ≈ neq ≠ ne ≠ leq ≤ le ≤ geq ≥ ge ≥ pm ± cdot · times × div ÷ to → rightarrow → leftarrow ← equiv ≡ cap ∩ prime ′ sim ~ mid | vert | star * ast * colon : dots … ldots … cdots … ell l lt < gt >';
const NAMES = 'log ln exp min max arg sin cos tan lim sup inf Pr det dim';

export const SIGNS: ReadonlyMap<string, string> = new Map([
  ...pairsOf(`${GREEK} ${OPERATORS}`),
  ...NAMES.split(' ').map((name) => [name, name] as const),
  ['lbrace', '\ue002'],
  ['rbrace', '\ue003'],
  ['in', 'in'],
  ['notin', 'not in'],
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

// Frames around whole formulas. Others, such as 'pmatrix' and 'cases', lay a formula out in rows
// and columns, which one line of text cannot show; those stay as they were typed.
const FRAME = /\\(?:begin|end)\{(?:equation|align|aligned|gather|gathered|split|eqnarray|multline)\*?\}/g;
const LINE_BREAK = /\\\\|\\newline(?![A-Za-z])/g;
const SPACING = /\\[,;:!> ]|\\q?quad(?![A-Za-z])|\\hspace\*?\{[^{}]*\}|\\(?:tag|label)\*?\{[^{}]*\}|\\color\{[^{}]*\}|[&~]/g;
const INDEPENDENT = /\\perp\s*\\perp(?![A-Za-z])/g;
// LaTeX allows spaces around the sign: 'z _ {a}' is 'z_{a}'.
const SPACED_SCRIPT = /(?<!\s)\s*([_^])\s*/g;
// '10^65' means 10 to the power of 6, then a 5: without braces, one sign is raised.
const SCRIPT_OF_ONE_SIGN = /([_^])([A-Za-z0-9])(?=[A-Za-z0-9])/g;
const SCRIPT_OF_ONE_COMMAND = /([_^])(\\[A-Za-z]{1,30})(?=\\)/g;
const SIZE_COMMAND = /\\(?:left|right|[bB]igg?[lr]?|displaystyle|textstyle|limits|nolimits|nonumber|notag)(?![A-Za-z])\.?/g;
// Commands that only choose a kind of letter.
const FONT = 'text|textbf|textit|textrm|mathrm|mathbf|mathbb|mathcal|mathit|operatorname|boldsymbol|bm';
const FONT_WITH_GROUP = new RegExp(`\\\\(?:${FONT})\\*?\\s*\\{([^{}]*)\\}`, 'g');
const FONT_ALONE = new RegExp(`\\\\(?:${FONT})(?![A-Za-z])\\*?\\s*`, 'g');
const FRACTION = /\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g;
const SHORT_FRACTION = /\\[dt]?frac\s*([A-Za-z0-9])\s*([A-Za-z0-9])/g;
const BRACE_WITH_NOTE = /\\(?:under|over)brace\s*\{([^{}]*)\}\s*[_^]\s*\{([^{}]*)\}/g;
const ROOT = /\\sqrt\s*\{([^{}]*)\}/g;
const ACCENT = /\\(?:wide)?(hat|bar|tilde|vec)\s*\{([^{}]*)\}/g;
const OVERLINE = /\\overline\s*\{([^{}]*)\}/g;
const ACCENT_ON_LETTER = /\\(hat|bar|tilde|vec)\s*(\p{L})/gu;
const SCRIPT = /([_^])\{([^{}]*)\}/g;
const GROUP = /\{([^{}]*)\}/g;

// Null when the formula has something in it that is not known.
export function plainMath(formula: string): string | null {
  if (formula.length > MAX_FORMULA_CHARACTERS) {
    return null;
  }
  // '\{' shows a brace, while '{' only groups; a sign that no text has holds its place.
  let text = formula.replace(/\\\{/g, '\ue002').replace(/\\\}/g, '\ue003');
  text = text.replace(LINE_BREAK, '; ').replace(FRAME, ' ').replace(SPACING, ' ').replace(SIZE_COMMAND, '').replace(INDEPENDENT, ' is independent of ');
  text = text.replace(SPACED_SCRIPT, '$1');
  text = text.replace(SCRIPT_OF_ONE_SIGN, '$1$2 ').replace(SCRIPT_OF_ONE_COMMAND, '$1$2 ').replace(/\\([%$#_])/g, '$1');
  text = text.replace(/\\([A-Za-z]+)/g, (command, name: string) => asWord(SIGNS.get(name) ?? command));

  // From the inside out: each round replaces the groups that hold no other group.
  for (let round = 0; round < MAX_NESTING; round += 1) {
    const before = text;
    text = text
      .replace(FONT_WITH_GROUP, '$1')
      .replace(BRACE_WITH_NOTE, (_match, inner: string, note: string) => `${inBrackets(inner)} [${note.trim()}]`)
      .replace(ACCENT_ON_LETTER, '$1($2)')
      .replace(ACCENT, (_match, name: string, inner: string) => `${name}(${inner.trim()})`)
      .replace(OVERLINE, (_match, inner: string) => `bar(${inner.trim()})`)
      .replace(ROOT, (_match, inner: string) => `√(${inner.trim()})`)
      .replace(FRACTION, asFraction)
      .replace(SHORT_FRACTION, asFraction)
      .replace(SCRIPT, (_match, sign: string, inner: string) => `${sign}${asIndex(inner)} `);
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
  text = text.replace(/\^([23])(?![\p{L}\d])/gu, (_match, digit: string) => (digit === '2' ? '²' : '³'));
  text = text.replaceAll('\ue002', '{').replaceAll('\ue003', '}');
  return tidied(text);
}

// A word such as 'in' or 'log' must not run into the letters beside it.
function asWord(sign: string): string {
  return /^[A-Za-z ]{2,}$/.test(sign) ? ` ${sign}\ue004` : sign;
}

function asFraction(_match: string, above: string, below: string): string {
  return ` ${inBrackets(above)}/${asDivisor(below)} `;
}

// One number, or one name with its index or its brackets. '1/2n' could be read as half of n.
const PLAIN_DIVISOR = /^(?:\d[\d.]*|[\p{L}√]+(?:\([^()]*\))?)(?:[_^][\p{L}\d]+|[²³])*$/u;

function asDivisor(below: string): string {
  const text = tidied(below);
  return PLAIN_DIVISOR.test(text) ? text : `(${text})`;
}

const CLOSING = '),.;:²³_^';

// Single spaces, and none where the steps above left one inside a bracket or before a sign that
// belongs to the word before it.
function tidied(text: string): string {
  const spaced = text.replace(/\ue004(?=[\p{L}\d])/gu, ' ').replaceAll('\ue004', '');
  const words = spaced.split(/\s+/).filter((word) => word !== '');
  let result = '';
  for (const word of words) {
    const isJoined = result === '' || result.endsWith('(') || CLOSING.includes(word.charAt(0));
    result += isJoined ? word : ` ${word}`;
  }
  return result.replace(/^[; ]+|[; ]+$/g, '');
}

// Only an index that is one number, one word or one sign goes without brackets: 'e^2x' reads as e
// squared, times x.
const PLAIN_INDEX = /^(?:\d*|\p{L}+|.|\([^()]*\))$/u;

export function asIndex(inner: string): string {
  const text = tidied(inner);
  return PLAIN_INDEX.test(text) ? text : `(${text})`;
}

// What a fraction holds needs brackets once it is more than one name or number.
function inBrackets(inner: string): string {
  const text = tidied(inner);
  return /[\s+\-−*/=,]/.test(text) ? `(${text})` : text;
}
