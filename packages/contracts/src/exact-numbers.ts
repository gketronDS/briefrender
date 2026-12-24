// Finds numbers in JSON text that change when JavaScript reads them. JSON.parse rounds a number
// to the nearest one it can hold and says nothing, so 9007199254740993 becomes ...992. In a
// brief that would show a figure nobody wrote.

export interface InexactNumber {
  written: string;
  read: number;
  // False for a whole number beyond the safe range that happens to read as itself.
  changes: boolean;
}

// `reviver` gets the number's source text as a third argument (Node 21 and later); the
// TypeScript library types do not know it yet.
type SourceReviver = (key: string, value: unknown, context: { source?: string }) => unknown;
const parseWithSource = JSON.parse as (text: string, reviver: SourceReviver) => unknown;

// Call it only with text that has already parsed and has the expected shape: a reviver visits
// nested values by recursion, so extremely deep nesting would overflow the call stack.
export function findInexactNumbers(jsonText: string): InexactNumber[] {
  const found: InexactNumber[] = [];
  parseWithSource(jsonText, (_key, value, { source }) => {
    if (typeof value === 'number' && source !== undefined) {
      const isUnsafeInteger = Number.isInteger(value) && !Number.isSafeInteger(value);
      const changes = decimalForm(source) !== decimalForm(String(value));
      if (isUnsafeInteger || changes) {
        found.push({ written: source, read: value, changes });
      }
    }
    return value;
  });
  return found;
}

const NUMBER_PARTS = /^-?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;

// One spelling per value: the significant digits and a power of ten, so '2.50', '2.5' and
// '25e-1' all give '25e-1'. Text that is not a finite number ('Infinity') is returned as it is.
function decimalForm(numberText: string): string {
  const parts = NUMBER_PARTS.exec(numberText);
  if (parts === null) {
    return numberText;
  }
  const [, whole = '', fraction = '', exponent = '0'] = parts;
  const digits = whole + fraction;
  // Loops, not patterns such as /0+$/, which take quadratic time on a long run of zeros.
  let start = 0;
  while (digits[start] === '0') start += 1;
  let end = digits.length;
  while (end > start && digits[end - 1] === '0') end -= 1;
  if (start === end) {
    return '0';
  }
  const powerOfTen = Number(exponent) - fraction.length + (digits.length - end);
  const sign = numberText.startsWith('-') ? '-' : '';
  return `${sign}${digits.slice(start, end)}e${powerOfTen}`;
}
