// Small copies of Python's own text and number behaviour, so the prompts and the
// annotated deck come out character for character as the Python reference wrote them
// (aacc dev@6b93724, packages/pipeline/src/pipeline). Each function names the Python
// behaviour it copies and where the reference uses it. The recorded results of the real
// Python functions are in apps/orchestrator/fixtures/reference/python-text-cases.json.
//
// Every number these functions format is treated as a Python float: every number the
// reference formats here is one (python-pptx chart values, audit scores, featurability).
// JSON cannot tell 25 from 25.0, so the type cannot be read back from deck.json.
//
// Python strings are sequences of code points; JavaScript strings are sequences of
// UTF-16 units, where an emoji takes two. Wherever Python counts or cuts, these
// functions walk the text with `for ... of`, which yields one code point at a time.

// The characters for which Python's `str.isspace()` is true. `str.split()`, `str.strip()`
// and the regular expression `\s` all use exactly this set. JavaScript's `\s` and `trim()`
// differ: they miss \x1c-\x1f and \x85, and they include \ufeff, which Python keeps.
// Every character here is a single UTF-16 unit.
export const PYTHON_WHITESPACE = /[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/u;

const PYTHON_WHITESPACE_RUN = new RegExp(`${PYTHON_WHITESPACE.source}+`, 'u');

// _text.py `sanitize_for_prompt`: drop control characters except '\n' (keep every code
// point >= 32), then keep the first `maxLength` code points. The reference applies it to
// every piece of deck text it puts in a prompt (chart data and table rows here, with a
// cap of 2000; unit text, notes and evidence in the outline and narration prompts).
export function sanitizeForPrompt(text: string, maxLength: number): string {
  const kept: string[] = [];
  for (const character of text) {
    if (kept.length >= maxLength) {
      break;
    }
    const codePoint = character.codePointAt(0) ?? 0;
    if (character === '\n' || codePoint >= 32) {
      kept.push(character);
    }
  }
  return kept.join('');
}

// Python's `repr(float)`, which `str(float)`, `json.dumps` and f-strings also use.
// It writes the shortest digits that read back as the same double (as JavaScript does),
// but lays them out differently: scientific notation when the decimal exponent is below -4
// or at least 16, with a sign and at least two exponent digits ('1e+16', '1e-05'),
// and '.0' after a whole number ('10.0'). Used for chart values in evidence and insights.
export function pythonFloatRepr(value: number): string {
  if (Number.isNaN(value)) {
    return 'nan';
  }
  if (value === Infinity) {
    return 'inf';
  }
  if (value === -Infinity) {
    return '-inf';
  }
  if (value === 0) {
    return Object.is(value, -0) ? '-0.0' : '0.0';
  }

  // toExponential() with no argument gives the shortest round-trip digits: '-1.25e+3'.
  const [mantissaText = '', exponentText = '0'] = value.toExponential().split('e');
  const exponent = Number(exponentText);
  const sign = mantissaText.startsWith('-') ? '-' : '';
  const digits = mantissaText.replace('-', '').replace('.', '');

  const usesScientific = exponent < -4 || exponent >= 16;
  if (usesScientific) {
    return sign + scientificLayout(digits, exponent);
  }
  return sign + fixedLayout(digits, exponent);
}

// '12345', 17 -> '1.2345e+17'; '1', -5 -> '1e-05'.
function scientificLayout(digits: string, exponent: number): string {
  const firstDigit = digits.slice(0, 1);
  const otherDigits = digits.slice(1);
  const mantissa = otherDigits === '' ? firstDigit : `${firstDigit}.${otherDigits}`;
  const exponentSign = exponent < 0 ? '-' : '+';
  const exponentDigits = String(Math.abs(exponent)).padStart(2, '0');
  return `${mantissa}e${exponentSign}${exponentDigits}`;
}

// '1', 1 -> '10.0'; '57', 0 -> '5.7'; '1', -4 -> '0.0001'.
function fixedLayout(digits: string, exponent: number): string {
  if (exponent < 0) {
    const leadingZeros = '0'.repeat(-exponent - 1);
    return `0.${leadingZeros}${digits}`;
  }
  const integerLength = exponent + 1;
  const integerPart = digits.slice(0, integerLength).padEnd(integerLength, '0');
  const fractionPart = digits.slice(integerLength);
  return `${integerPart}.${fractionPart === '' ? '0' : fractionPart}`;
}

// Python's `repr()` of a str, float, None, bool, list or dict (every number a float).
// The outline prompt carries `str(element.analysis.model_dump())`, which is this.
export function pythonRepr(value: unknown): string {
  if (value === null) {
    return 'None';
  }
  if (typeof value === 'boolean') {
    return value ? 'True' : 'False';
  }
  if (typeof value === 'number') {
    return pythonFloatRepr(value);
  }
  if (typeof value === 'string') {
    return pythonStringRepr(value);
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => pythonRepr(item));
    return `[${items.join(', ')}]`;
  }
  if (isPlainObject(value)) {
    const members = Object.entries(value).map(([key, member]) => `${pythonStringRepr(key)}: ${pythonRepr(member)}`);
    return `{${members.join(', ')}}`;
  }
  throw new Error(`pythonRepr cannot write a value of type ${typeof value}`);
}

// Python's `repr(str)`. Quote choice: single quotes, unless the text has a single quote
// and no double quote. Escapes: the chosen quote and backslash, \t \n \r, other ASCII
// control characters as \xNN, and every character Python calls non-printable (Unicode
// categories Other and Separator, except the space) as \xNN, \uNNNN or \UNNNNNNNN.
// Everything else, emoji and accented letters included, is written as is.
function pythonStringRepr(text: string): string {
  const quote = text.includes("'") && !text.includes('"') ? '"' : "'";
  const pieces: string[] = [];
  for (const character of text) {
    pieces.push(reprCharacter(character, quote));
  }
  return `${quote}${pieces.join('')}${quote}`;
}

const REPR_SIMPLE_ESCAPES: Readonly<Record<string, string>> = { '\t': '\\t', '\n': '\\n', '\r': '\\r' };

// Which characters are in these categories comes from a Unicode database: Python's own
// for the reference (parity recorded with Python 3.13.18), Node's ICU for this code.
// A character assigned in a newer Unicode version than one of them knows can be escaped
// differently from that Python, and differently between Node versions.
const PYTHON_NON_PRINTABLE = /^[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]$/u;

function reprCharacter(character: string, quote: string): string {
  if (character === quote || character === '\\') {
    return `\\${character}`;
  }
  const simpleEscape = REPR_SIMPLE_ESCAPES[character];
  if (simpleEscape !== undefined) {
    return simpleEscape;
  }
  const codePoint = character.codePointAt(0) ?? 0;
  if (codePoint < 0x20 || codePoint === 0x7f) {
    return `\\x${hexDigits(codePoint, 2)}`;
  }
  if (codePoint < 0x7f) {
    return character;
  }
  if (!PYTHON_NON_PRINTABLE.test(character)) {
    return character;
  }
  if (codePoint <= 0xff) {
    return `\\x${hexDigits(codePoint, 2)}`;
  }
  if (codePoint <= 0xffff) {
    return `\\u${hexDigits(codePoint, 4)}`;
  }
  return `\\U${hexDigits(codePoint, 8)}`;
}

// Lower-case hexadecimal, as Python writes it in escapes.
function hexDigits(value: number, width: number): string {
  return value.toString(16).padStart(width, '0');
}

// Python's `json.dumps(value)` with its defaults: ensure_ascii (every character outside
// ' ' to '~' becomes \uXXXX, an emoji as its two UTF-16 halves), separators ', ' and ': ',
// numbers as Python floats ('10.0'). The chart one-liner prompt carries this.
export function pythonJsonDumps(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (typeof value === 'number') {
    return jsonFloat(value);
  }
  if (typeof value === 'string') {
    return jsonString(value);
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => pythonJsonDumps(item));
    return `[${items.join(', ')}]`;
  }
  if (isPlainObject(value)) {
    const members = Object.entries(value).map(([key, member]) => `${jsonString(key)}: ${pythonJsonDumps(member)}`);
    return `{${members.join(', ')}}`;
  }
  throw new Error(`pythonJsonDumps cannot write a value of type ${typeof value}`);
}

// json.dumps writes a float with repr(), except the three values JSON has no word for.
function jsonFloat(value: number): string {
  if (Number.isNaN(value)) {
    return 'NaN';
  }
  if (value === Infinity) {
    return 'Infinity';
  }
  if (value === -Infinity) {
    return '-Infinity';
  }
  return pythonFloatRepr(value);
}

const JSON_SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
  '"': '\\"',
  '\\': '\\\\',
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
  '\b': '\\b',
  '\f': '\\f',
};

// Walks UTF-16 units on purpose: json.dumps writes a character above \uffff as its two
// surrogate halves ('😀' -> '\ud83d\ude00'), which is exactly one escape per unit.
function jsonString(text: string): string {
  const pieces: string[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charAt(index);
    const unitCode = text.charCodeAt(index);
    const simpleEscape = JSON_SIMPLE_ESCAPES[unit];
    if (simpleEscape !== undefined) {
      pieces.push(simpleEscape);
    } else if (unitCode >= 0x20 && unitCode <= 0x7e) {
      pieces.push(unit);
    } else {
      pieces.push(`\\u${hexDigits(unitCode, 4)}`);
    }
  }
  return `"${pieces.join('')}"`;
}

// annotate.py `_verbatim`: a string as is, anything else as `str(value)`. For None, bools,
// floats, lists and dicts, Python's str() is the same text as repr(). Used for every
// chart category, series name, value and table cell the annotators turn into evidence.
export function pythonVerbatim(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  return pythonRepr(value);
}

// Python truthiness, for every `a or b` and `if value:` the reference writes. None, False,
// 0, '', [] and {} are false. NaN is true in Python, unlike in JavaScript.
// `undefined` (a key that is missing, Python's `dict.get` returning None) is false.
export function pythonTruthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false) {
    return false;
  }
  if (typeof value === 'number') {
    return value !== 0;
  }
  if (typeof value === 'string' || Array.isArray(value)) {
    return value.length > 0;
  }
  if (isPlainObject(value)) {
    return Object.keys(value).length > 0;
  }
  return true;
}

// Python's `dict.get(key)`: the value, or None (null) when the key is missing.
// `Object.hasOwn`, so a key such as 'toString' is not read from Object.prototype.
export function pythonGet(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : null;
}

// Python's `a or b or c`: the first truthy operand, else the last one.
export function pythonOr(...operands: unknown[]): unknown {
  for (const operand of operands) {
    if (pythonTruthy(operand)) {
      return operand;
    }
  }
  return operands[operands.length - 1];
}

// `isinstance(v, int | float)` as a number: a bool counts too (True is 1, False is 0),
// because Python's bool is a kind of int. Anything else is not a number (null).
export function pythonNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  return null;
}

// Python's `sum(floats)` since Python 3.12: compensated (Neumaier) summation, which keeps
// the rounding error of each addition in `compensation` and adds it back at the end. So
// sum([0.1] * 10) is 1.0 in Python, where adding left to right gives 0.9999999999999999.
// The reference sums seconds with it (derive_target_duration and the plan's total_duration),
// and those sums reach plan.json. Copied from CPython's builtin_sum_impl.
export function pythonSum(values: readonly number[]): number {
  let total = 0.0;
  let compensation = 0.0;
  for (const value of values) {
    const newTotal = total + value;
    // Whichever operand is larger keeps its digits; the lost low digits of the other are
    // recovered exactly by this subtraction.
    if (Math.abs(total) >= Math.abs(value)) {
      compensation += total - newTotal + value;
    } else {
      compensation += value - newTotal + total;
    }
    total = newTotal;
  }
  // CPython adds the compensation only when it is non-zero and finite, so an infinite or
  // overflowed sum does not turn into NaN.
  if (compensation !== 0 && Number.isFinite(compensation)) {
    total += compensation;
  }
  return total;
}

// Python's `round(x, n)`: the double's exact decimal value rounded to n digits, ties to
// even, read back as a double. JavaScript's toFixed rounds exact ties up instead
// (0.125 -> '0.13'), so the rounding is done here on the exact digits. audit.py rounds the
// overall score with it (n = 1) and the featurability scorer rounds its score (n = 4).
export function roundHalfEven(value: number, digits: number): number {
  if (!Number.isFinite(value)) {
    return value;
  }
  return Number(roundedDecimalText(value, digits));
}

// Python's `round(x)` with no digits: the nearest integer, ties to even (2.5 -> 2,
// 3.5 -> 4, -2.5 -> -2). The narration word budgets use it.
export function pythonRoundToInt(value: number): number {
  // A double this large has no fraction part.
  if (Math.abs(value) >= 2 ** 52) {
    return value;
  }
  const below = Math.floor(value);
  // Exact: value and its floor are close enough that the subtraction loses nothing.
  const fraction = value - below;
  let rounded: number;
  if (fraction < 0.5) {
    rounded = below;
  } else if (fraction > 0.5) {
    rounded = below + 1;
  } else {
    rounded = below % 2 === 0 ? below : below + 1;
  }
  // Python's int has no negative zero: round(-0.4) is 0. Adding 0 turns -0 into 0.
  return rounded + 0;
}

// Python's `format(x, '.Nf')` (and f'{x:.Nf}'): the exact decimal value rounded to N
// digits, ties to even, keeping a minus sign on a negative value that rounds to zero
// ('-0.00'). The outline prompt writes featurability with '.2f'; the narration prompt
// writes seconds with '.0f'.
export function formatFixed(value: number, digits: number): string {
  if (!Number.isFinite(value)) {
    return pythonFloatRepr(value);
  }
  return roundedDecimalText(value, digits);
}

// The double's exact decimal value, rounded to `digits` fraction digits with ties to even.
function roundedDecimalText(value: number, digits: number): string {
  if (!Number.isInteger(digits) || digits < 0 || digits > 100) {
    throw new Error(`rounding to ${digits} digits is not supported`);
  }
  const exact = exactDecimal(value);
  // padEnd: a whole number written by BigInt has no fraction digits at all.
  const keptText = exact.integerDigits + exact.fractionDigits.padEnd(digits, '0').slice(0, digits);
  const droppedText = exact.fractionDigits.slice(digits);

  let kept = BigInt(keptText);
  if (roundsUp(keptText, droppedText)) {
    kept += 1n;
  }

  // Put the decimal point back: the last `digits` digits are the fraction.
  const keptDigits = kept.toString().padStart(digits + 1, '0');
  const integerPart = keptDigits.slice(0, keptDigits.length - digits);
  const fractionPart = keptDigits.slice(keptDigits.length - digits);
  const sign = exact.negative ? '-' : '';
  return digits === 0 ? `${sign}${integerPart}` : `${sign}${integerPart}.${fractionPart}`;
}

// Half-even: above half rounds up, below half down, exactly half rounds to the even digit.
function roundsUp(keptText: string, droppedText: string): boolean {
  const firstDropped = droppedText.slice(0, 1);
  if (firstDropped === '' || firstDropped < '5') {
    return false;
  }
  if (firstDropped > '5') {
    return true;
  }
  const restIsZero = /^0*$/.test(droppedText.slice(1));
  if (!restIsZero) {
    return true;
  }
  const lastKept = Number(keptText.slice(-1));
  return lastKept % 2 === 1;
}

interface ExactDecimal {
  negative: boolean;
  integerDigits: string;
  fractionDigits: string;
}

// toFixed(100) is exact for every double from 1e-21 up to 1e21 whose last binary digit
// is no finer than 2^-100, which covers all the scores, seconds and chart values these
// functions round. Above 1e21 toFixed switches to exponent form, but every such double
// is a whole number, so BigInt writes it exactly.
function exactDecimal(value: number): ExactDecimal {
  const negative = value < 0 || Object.is(value, -0);
  const magnitude = Math.abs(value);
  if (magnitude >= 1e21) {
    return { negative, integerDigits: BigInt(magnitude).toString(), fractionDigits: '' };
  }
  const [integerDigits = '0', fractionDigits = ''] = magnitude.toFixed(100).split('.');
  return { negative, integerDigits, fractionDigits };
}

// Python's `str.split()` with no argument: split on runs of Python whitespace and drop
// empty pieces. The reference counts narration words with it.
export function pythonSplitWhitespace(text: string): string[] {
  return text.split(PYTHON_WHITESPACE_RUN).filter((part) => part !== '');
}

// Python's `str.strip()` with no argument: trims Python whitespace (see PYTHON_WHITESPACE).
// The annotators strip the model's reply with it; narration strips each sentence.
export function pythonStrip(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && PYTHON_WHITESPACE.test(text.charAt(start))) {
    start += 1;
  }
  while (end > start && PYTHON_WHITESPACE.test(text.charAt(end - 1))) {
    end -= 1;
  }
  return text.slice(start, end);
}

// annotate.py TextAnnotator: `re.split(r"(?<=[.!?])\s+", text)`, keeping only the parts
// whose strip() is not empty. Python's `\s` is the str.isspace() set, so the split uses
// PYTHON_WHITESPACE rather than JavaScript's `\s`.
const SENTENCE_BOUNDARY = new RegExp(`(?<=[.!?])${PYTHON_WHITESPACE.source}+`, 'u');

export function splitSentences(text: string): string[] {
  return text.split(SENTENCE_BOUNDARY).filter((part) => pythonStrip(part) !== '');
}

// Python's `template.format(name=value, ...)` with named fields only. One pass over the
// template: a value that itself contains '{name}' is inserted as is, never filled again.
// '{{' and '}}' are Python's escaped braces. A field with no value, or a lone brace,
// is an error, as in Python (KeyError, ValueError).
const TEMPLATE_PART = /\{\{|\}\}|\{([^{}]*)\}|[{}]/g;

export function fillPromptTemplate(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(TEMPLATE_PART, (part: string, fieldName: string | undefined) => {
    if (part === '{{') {
      return '{';
    }
    if (part === '}}') {
      return '}';
    }
    if (fieldName === undefined) {
      throw new Error(`the prompt template has a lone "${part}"`);
    }
    if (!Object.hasOwn(values, fieldName)) {
      throw new Error(`the prompt template field {${fieldName}} has no value`);
    }
    return values[fieldName] ?? '';
  });
}

// A plain JSON-style object (a Python dict): not null, not an array, not a class instance.
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
