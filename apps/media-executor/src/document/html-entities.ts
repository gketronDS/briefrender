// The signs that HTML writes as names or numbers, such as '&lt;' or '&#39;'. Only the names that
// ordinary pages use are known; another one stays as it is.
const NAMED = new Map([
  ['nbsp', ' '], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['amp', '&'], ['apos', "'"],
  ['ndash', '–'], ['mdash', '—'], ['hellip', '…'], ['lsquo', '‘'], ['rsquo', '’'], ['ldquo', '“'], ['rdquo', '”'], ['laquo', '«'], ['raquo', '»'],
  ['copy', '©'], ['reg', '®'], ['trade', '™'], ['deg', '°'], ['plusmn', '±'], ['times', '×'], ['divide', '÷'], ['middot', '·'], ['bull', '•'],
  ['euro', '€'], ['pound', '£'], ['yen', '¥'], ['cent', '¢'], ['sect', '§'], ['para', '¶'], ['frac12', '½'], ['frac14', '¼'], ['frac34', '¾'],
  ['larr', '←'], ['rarr', '→'], ['uarr', '↑'], ['darr', '↓'], ['le', '≤'], ['ge', '≥'], ['ne', '≠'], ['asymp', '≈'], ['minus', '−'], ['infin', '∞'],
  ['shy', ''], ['zwnj', ''], ['zwj', ''], ['ensp', ' '], ['emsp', ' '], ['thinsp', ' '],
  ['auml', 'ä'], ['ouml', 'ö'], ['uuml', 'ü'], ['Auml', 'Ä'], ['Ouml', 'Ö'], ['Uuml', 'Ü'], ['szlig', 'ß'], ['eacute', 'é'], ['egrave', 'è'],
  ['ecirc', 'ê'], ['agrave', 'à'], ['aacute', 'á'], ['acirc', 'â'], ['ccedil', 'ç'], ['ntilde', 'ñ'], ['oacute', 'ó'], ['iacute', 'í'], ['uacute', 'ú'],
]);
const ENTITY = /&(?:([a-zA-Z][a-zA-Z0-9]{1,9})|#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6}));/g;
const LAST_CHARACTER = 0x10ffff;

// In one pass, so that '&amp;lt;' becomes the text '&lt;' and not '<'.
export function withoutEntities(text: string): string {
  return text.replace(ENTITY, (entity, name?: string, decimal?: string, hex?: string) => {
    if (name !== undefined) {
      return NAMED.get(name) ?? entity;
    }
    const code = decimal !== undefined ? Number(decimal) : Number.parseInt(hex ?? '', 16);
    return code <= LAST_CHARACTER ? String.fromCodePoint(code) : entity;
  });
}
