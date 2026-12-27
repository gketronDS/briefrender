// Finds a quote in the passage it is said to come from. A model copies text almost exactly: it
// may join lines, or type a straight quotation mark for a curly one. Those differences are
// allowed; any other is not. What is returned is the source's own wording, never the model's.
const SAME_SIGN: Readonly<Record<string, string>> = {
  '\u2018': "'",
  '\u2019': "'",
  '\u201c': '"',
  '\u201d': '"',
  '\u2010': '-',
  '\u2011': '-',
  '\u2013': '-',
  '\u2014': '-',
  '\u2212': '-',
};
const SIGN_WITH_A_TWIN = new RegExp(`[${Object.keys(SAME_SIGN).join('')}]`, 'g');
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

// The source's words on one line. Quotes are kept, shown and compared in this form.
export function onOneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

// As long as the text it is given, so that a position in one is the same position in the other.
function withPlainSigns(text: string): string {
  return text.replace(SIGN_WITH_A_TWIN, (sign) => SAME_SIGN[sign] ?? sign);
}

// The passage's own words for this quote, or null when it does not hold them as whole words.
export function findQuote(quote: string, passageText: string): string | null {
  const passage = onOneLine(passageText);
  const plainPassage = withPlainSigns(passage);
  const wanted = withPlainSigns(onOneLine(quote));
  if (wanted === '') {
    return null;
  }
  for (let start = plainPassage.indexOf(wanted); start !== -1; start = plainPassage.indexOf(wanted, start + 1)) {
    const end = start + wanted.length;
    if (!cutsAWord(plainPassage, start, end)) {
      return passage.slice(start, end);
    }
  }
  return null;
}

// "5%" stands in "95%", "0.5%" and "-5%", but none of them says "5%".
function cutsAWord(text: string, start: number, end: number): boolean {
  const before = [...text.slice(Math.max(0, start - 3), start)];
  const after = [...text.slice(end, end + 3)];
  const first = [...text.slice(start, start + 2)][0] ?? '';
  const last = [...text.slice(Math.max(start, end - 2), end)].at(-1) ?? '';
  const isWordCut = (one: string | undefined, other: string | undefined) => LETTER_OR_DIGIT.test(one ?? '') && LETTER_OR_DIGIT.test(other ?? '');
  if (isWordCut(before.at(-1), first) || isWordCut(last, after[0])) {
    return true;
  }
  const isDigit = (sign: string | undefined) => /^\p{N}$/u.test(sign ?? '');
  const isJoinedBefore = /^[.,]$/.test(before.at(-1) ?? '') && isDigit(before.at(-2));
  // A minus sign stands after a space or a bracket; a hyphen, as in "GPT-5", after a letter.
  const isNegative = before.at(-1) === '-' && !LETTER_OR_DIGIT.test(before.at(-2) ?? '');
  const isJoinedAfter = (/^[.,]$/.test(after[0] ?? '') && isDigit(after[1])) || after[0] === '%';
  return (isDigit(first) && (isJoinedBefore || isNegative)) || (isDigit(last) && isJoinedAfter);
}
