// The signs that HTML writes as names or numbers, such as '&lt;' or '&#39;'. The names that
// ordinary pages use are known; another one stays as it is.

// The names of the characters 160 to 255, in their order.
const LATIN_NAMES = `
  nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo
  frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve
  Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute
  ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml
`;
// The Greek letters, from 913 on. Number 930 stands for no letter, so its place is '-'.
const GREEK_NAMES = `
  Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho - Sigma Tau Upsilon Phi Chi Psi Omega
`;
const SMALL_GREEK_NAMES = `
  alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigmaf sigma tau upsilon phi chi psi omega
`;

const NAMED = new Map([
  ...namesFrom(160, LATIN_NAMES), ...namesFrom(913, GREEK_NAMES), ...namesFrom(945, SMALL_GREEK_NAMES),
  ['lt', '<'], ['gt', '>'], ['quot', '"'], ['amp', '&'], ['apos', "'"],
  ['ndash', '–'], ['mdash', '—'], ['hellip', '…'], ['lsquo', '‘'], ['rsquo', '’'], ['sbquo', '‚'], ['ldquo', '“'], ['rdquo', '”'], ['bdquo', '„'],
  ['lsaquo', '‹'], ['rsaquo', '›'], ['trade', '™'], ['bull', '•'], ['euro', '€'], ['permil', '‰'], ['prime', '′'], ['Prime', '″'], ['dagger', '†'], ['Dagger', '‡'],
  ['OElig', 'Œ'], ['oelig', 'œ'], ['Scaron', 'Š'], ['scaron', 'š'], ['check', '✓'],
  ['larr', '←'], ['rarr', '→'], ['uarr', '↑'], ['darr', '↓'], ['harr', '↔'], ['rArr', '⇒'], ['hArr', '⇔'],
  ['le', '≤'], ['ge', '≥'], ['ne', '≠'], ['asymp', '≈'], ['equiv', '≡'], ['minus', '−'], ['infin', '∞'], ['sum', '∑'], ['prod', '∏'], ['radic', '√'],
  ['part', '∂'], ['int', '∫'], ['nabla', '∇'], ['isin', '∈'], ['notin', '∉'], ['cap', '∩'], ['cup', '∪'], ['sub', '⊂'], ['sup', '⊃'], ['prop', '∝'],
  ['forall', '∀'], ['exist', '∃'], ['empty', '∅'], ['and', '∧'], ['or', '∨'], ['sim', '∼'],
  // Signs that show nothing, or only a gap.
  ['nbsp', ' '], ['shy', ''], ['zwnj', ''], ['zwj', ''], ['ensp', ' '], ['emsp', ' '], ['thinsp', ' '],
]);
const ENTITY = /&(?:([a-zA-Z][a-zA-Z0-9]{1,9})|#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6}));/g;
const LAST_CHARACTER = 0x10ffff;
const REPLACEMENT = '\ufffd';

function namesFrom(firstCode: number, names: string): [string, string][] {
  return names.trim().split(/\s+/).map((name, index) => [name, String.fromCodePoint(firstCode + index)]);
}

// In one pass, so that '&amp;lt;' becomes the text '&lt;' and not '<'.
export function withoutEntities(text: string): string {
  return text.replace(ENTITY, (entity, name?: string, decimal?: string, hex?: string) => {
    if (name !== undefined) {
      return NAMED.get(name) ?? entity;
    }
    return characterOf(decimal !== undefined ? Number(decimal) : Number.parseInt(hex ?? '', 16));
  });
}

function characterOf(code: number): string {
  const isHalfOfPair = code >= 0xd800 && code <= 0xdfff;
  if (code === 0 || code > LAST_CHARACTER || isHalfOfPair) {
    return REPLACEMENT;
  }
  // Old pages mean the Windows signs by these numbers, as in '&#150;' for a dash.
  return code >= 0x80 && code <= 0x9f ? new TextDecoder('windows-1252').decode(Uint8Array.of(code)) : String.fromCodePoint(code);
}
