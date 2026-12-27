// The signs that HTML writes as names or numbers, such as '&lt;' or '&#39;'.
const NAMED = new Map([['nbsp', ' '], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['amp', '&'], ['apos', "'"]]);
const ENTITY = /&(?:(nbsp|lt|gt|quot|amp|apos)|#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6}));/g;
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
