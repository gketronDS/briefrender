// Reads a prompt the way a model would: which parts are our words, and which parts are data
// between tags. It does not use prompt-safety.ts, so a mistake there cannot hide itself.

export interface PromptStructure {
  // Every tag, and the id of every line of evidence, in order.
  outline: string[];
  // The text outside all tags: our instructions.
  instructions: string;
}

// What a reader, or Python's splitlines(), takes for the end of a line.
const ANY_LINE_BREAK = /\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/;

export function lineCount(text: string): number {
  return text.split(ANY_LINE_BREAK).length;
}

export function tagNamesIn(prompt: string): string[] {
  const names = [...prompt.matchAll(/<\/?([a-z_]+)/g)].map((match) => match[1] as string);
  return [...new Set(names)];
}

// '- [chart:axis:cat0] "July"' gives '- [chart:axis:cat0]'.
function evidenceIdsIn(text: string): string[] {
  const lines = text.split(ANY_LINE_BREAK);
  return lines.filter((line) => line.startsWith('- [')).map((line) => line.slice(0, line.indexOf(']') + 1));
}

// `tagNames` are the tags the prompt really uses. A model may also read a sloppy tag as one, so
// these count too: any letter case, no closing '>', spaces around the '/', invisible characters.
//
// For example, 'Sum up:\n<text>Hello</text>' gives
//   { outline: ['<text>', '</text>'], instructions: 'Sum up:\n' }
export function promptStructure(prompt: string, tagNames: readonly string[]): PromptStructure {
  const invisible = '\\p{Cf}\\p{DI}\\x7f-\\x9f';
  const tagStart = `<(?:[\\s${invisible}]*(/)[\\s${invisible}]*|[${invisible}]*)`;
  const anyTag = new RegExp(`${tagStart}(${tagNames.join('|')})(?![a-z_0-9])[^<>]*>?`, 'giu');
  const outline: string[] = [];
  let instructions = '';
  // The names of the open tags, the innermost last.
  const openTags: string[] = [];
  let position = 0;

  function readText(end: number): void {
    const text = prompt.slice(position, end);
    if (openTags.length === 0) {
      instructions += text;
    } else if (openTags.at(-1) === 'evidence') {
      outline.push(...evidenceIdsIn(text));
    }
  }

  for (const match of prompt.matchAll(anyTag)) {
    readText(match.index);
    outline.push(match[0]);
    position = match.index + match[0].length;
    if (match[1] === '/') {
      openTags.pop();
    } else if (!match[0].endsWith('/>')) {
      openTags.push((match[2] as string).toLowerCase());
    }
  }
  readText(prompt.length);
  return { outline, instructions };
}
