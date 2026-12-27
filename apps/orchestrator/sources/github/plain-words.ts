// A Markdown text as its reader sees it: without the stars of bold words, the backticks of code
// and the addresses of links. Whoever quotes a passage copies its words and leaves such marks out,
// and a quote has to match the passage. It takes out marks and pictures, and no word or number of
// the text. The marks that start a list item stay, since they show where one item ends.

// What stands behind a backslash or between backticks is not looked at for other marks.
const LITERAL = /\\([!-/:-@[-`{-~])|(?<!`)(`+)(?!`)([^]*?[^`])\2(?!`)/g;
// Marks the place of a literal. Passages never hold this character, because they are cleaned first.
const PLACE = '\u0000';

const ADDRESS = String.raw`\((?:[^()]|\([^()]*\))*\)`;
const PICTURE = new RegExp(String.raw`!\[[^[\]]*\](?:${ADDRESS}|\[[^[\]]*\])`, 'g');
const LINK = new RegExp(String.raw`\[([^[\]]*)\](?:${ADDRESS}|\[[^[\]]*\])`, 'g');
const BARE_ADDRESS = /<(https?:\/\/[^<>\s]+)>/g;
const TAG = /<\/?(?:p|div|a|b|i|em|strong|img|picture|source|span|sub|sup|kbd|code|center|details|summary|h[1-6]|br|hr|ul|ol|li|table|thead|tbody|tr|td|th)(?:\s[^<>]*)?\/?>/gi;
const QUOTE_MARK = /^[ ]{0,3}>[ ]?/gm;
// '[!TIP]' and its kind give a quote its colour.
const KIND_OF_QUOTE = /^[ ]*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ ]*$/gim;

// Marks around words, on one line or over a line break inside a paragraph. '2 * 3 * 4' and
// 'max_scene_count' have none.
const SAME_PARAGRAPH = String.raw`\n(?![ ]*(?:[-+*>]|\d+[.)]|\n))`;
const STARS = new RegExp(String.raw`(\*{1,3})(?=[^\s*])((?:[^*\n]|${SAME_PARAGRAPH})*[^\s*])\1(?!\*)`, 'g');
const UNDERSCORES = new RegExp(String.raw`(?<![\p{L}\p{N}_])(_{1,3})(?=[^\s_])((?:[^_\n]|${SAME_PARAGRAPH})*[^\s_])\1(?![\p{L}\p{N}_])`, 'gu');
const STRUCK_OUT = /~~(?=[^\s~])([^~\n]*[^\s~])~~/g;
// '**bold with *more* inside**' takes two rounds.
const ROUNDS = 2;

export function plainWords(markdown: string): string {
  const literals: string[] = [];
  let text = markdown.replace(LITERAL, (_whole, escaped: string | undefined, _ticks, code: string | undefined) => {
    literals.push(escaped ?? code ?? '');
    return `${PLACE}${literals.length - 1}${PLACE}`;
  });
  text = text.replace(QUOTE_MARK, '').replace(KIND_OF_QUOTE, '');
  text = text.replace(PICTURE, '').replace(LINK, '$1').replace(BARE_ADDRESS, '$1');
  // A space, so that the words of two cells or lines do not run together.
  text = text.replace(TAG, (tag) => (/^<\/?(?:br|hr|p|div|li|td|th|tr|h[1-6]|summary|details)\b/i.test(tag) ? ' ' : ''));
  for (let round = 0; round < ROUNDS; round += 1) {
    text = text.replace(STARS, '$2').replace(UNDERSCORES, '$2').replace(STRUCK_OUT, '$1');
  }
  return text.replace(/\u0000(\d+)\u0000/g, (_whole, index: string) => literals[Number(index)] ?? '');
}
