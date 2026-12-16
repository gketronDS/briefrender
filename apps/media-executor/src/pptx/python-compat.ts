// Small pieces of Python's own string and number parsing, so values read from
// chart XML come out exactly as python-pptx (and so the reference) reads them.

// The characters for which Python's `str.isspace()` is true. `str.strip()`,
// `int()` and `float()` all trim exactly these. JavaScript's `trim()` differs:
// it leaves \x1c-\x1f and \x85 in place and removes \ufeff, which Python keeps.
const PYTHON_WHITESPACE = new Set<string>([
  '\t', '\n', '\v', '\f', '\r',
  '\x1c', '\x1d', '\x1e', '\x1f',
  ' ', '\x85', '\xa0', '\u1680',
  '\u2000', '\u2001', '\u2002', '\u2003', '\u2004', '\u2005',
  '\u2006', '\u2007', '\u2008', '\u2009', '\u200a',
  '\u2028', '\u2029', '\u202f', '\u205f', '\u3000',
]);

// Python's `value.strip()` with no argument. Every character above is a
// single UTF-16 code unit, so indexing by code unit is safe here.
export function pythonStrip(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && PYTHON_WHITESPACE.has(value.charAt(start))) {
    start += 1;
  }
  while (end > start && PYTHON_WHITESPACE.has(value.charAt(end - 1))) {
    end -= 1;
  }
  return value.slice(start, end);
}

// A run of ASCII digits with single underscores allowed between digits, as in
// Python's numeric strings ("1_000" is fine, "1__0", "_1" and "1_" are not).
const DIGIT_PART = String.raw`\d(?:_?\d)*`;

// float() and int() trim less than str.strip(): CPython first turns non-ASCII
// whitespace into spaces, then trims only ASCII whitespace (space, \t, \n,
// \v, \f, \r). So \x1c-\x1f, which str.isspace() calls whitespace, are not
// trimmed and make the number invalid (checked against the reference's Python).
const NUMBER_SEPARATORS_NOT_TRIMMED = new Set<string>(['\x1c', '\x1d', '\x1e', '\x1f']);

function stripForNumber(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && isTrimmedAroundNumber(value.charAt(start))) {
    start += 1;
  }
  while (end > start && isTrimmedAroundNumber(value.charAt(end - 1))) {
    end -= 1;
  }
  return value.slice(start, end);
}

function isTrimmedAroundNumber(character: string): boolean {
  return PYTHON_WHITESPACE.has(character) && !NUMBER_SEPARATORS_NOT_TRIMMED.has(character);
}

const PYTHON_FLOAT = new RegExp(
  `^[+-]?(?:${DIGIT_PART}(?:\\.(?:${DIGIT_PART})?)?|\\.${DIGIT_PART})(?:[eE][+-]?${DIGIT_PART})?$`,
);
const PYTHON_FLOAT_SPECIAL = /^([+-]?)(inf|infinity|nan)$/i;
const PYTHON_INT = new RegExp(`^[+-]?${DIGIT_PART}$`);

// Python's `float(text)`: surrounding whitespace (see stripForNumber), a sign, digits with
// single underscores, a decimal point, an exponent, or inf / infinity / nan in
// any letter case. Anything else is what makes `float()` raise ValueError.
// Python also accepts non-ASCII decimal digits (for example Arabic-Indic);
// those are not accepted here, and chart caches are written with ASCII digits.
export function parsePythonFloat(text: string): number | 'not_a_float' {
  const stripped = stripForNumber(text);

  const special = PYTHON_FLOAT_SPECIAL.exec(stripped);
  if (special !== null) {
    const negative = special[1] === '-';
    const word = (special[2] ?? '').toLowerCase();
    if (word === 'nan') {
      return Number.NaN;
    }
    return negative ? -Infinity : Infinity;
  }

  if (!PYTHON_FLOAT.test(stripped)) {
    return 'not_a_float';
  }
  // Number() reads the same grammar once the underscores are gone, including
  // overflow to Infinity ("1e400"), as Python's float() does.
  return Number(stripped.replaceAll('_', ''));
}

// Python's `int(text)` in base 10: surrounding whitespace (see stripForNumber), a sign, and
// digits with single underscores. Leading zeros are allowed ("007" is 7).
// python-pptx reads every unsigned-int attribute (c:ptCount/@val, c:pt/@idx,
// c:order/@val) through `int()`, without checking the range on reading.
export function parsePythonInt(text: string): number | 'not_an_int' {
  const stripped = stripForNumber(text);
  if (!PYTHON_INT.test(stripped)) {
    return 'not_an_int';
  }
  return Number(stripped.replaceAll('_', ''));
}
