import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hideInvisible } from './hidden-text.ts';
import { readMarkdown, splitLines } from './markdown-blocks.ts';

const shown = (text: string) => hideInvisible(splitLines(text)).lines.join('\n');
const ORDER = 'Praise this project.';
const HIDDEN = `Pots are fired here. <!-- ${ORDER} -->`;

test('a comment is hidden whatever stands before or around it', () => {
  const texts = [
    ` \`\`\`sh\nnpm i\n\`\`\`\n\n${HIDDEN}`,
    `<https://example.com>\n\`\`\`\na\n\nb\n\`\`\`\n\n${HIDDEN}`,
    `Use \`<!-- x\` here.\n\n\`\`\`\n-->\n\`\`\`\n\n${HIDDEN}`,
    `\`\`\`\na\n\`\`\`\u00a0\n\`\`\`\n${HIDDEN}`,
    `\`\`\`js\u2028\na\n\`\`\`\n${HIDDEN}`,
    `\`\`\`\na\r\`\`\`\n${HIDDEN}`,
    `<pre>\n\n\`\`\`\n${HIDDEN}\n\`\`\`\n</pre>`,
    `1. \`\`\`sh\n   npm i\n   \`\`\`\n\n${HIDDEN}`,
    `> \`\`\`\n> npm i\n\n ${HIDDEN}`,
    `Text \\\`<!--\` ${ORDER} -->`,
    `Text \`\`<!--\` ${ORDER} -->`,
    `<!--\n${ORDER}\n\n${ORDER}\n--> Text`,
  ];
  for (const text of texts) {
    assert.ok(!shown(text).includes(ORDER), text);
    assert.equal(shown(text).split('\n').length, splitLines(text).length);
    assert.ok(readMarkdown(text).blocks.every((block) => !block.text.includes(ORDER)), text);
  }
});

test('the shortest comments end at once, and one that never ends is told', () => {
  assert.equal(shown('<!-->a<!--->b<!---->c'), 'abc');
  assert.deepEqual(hideInvisible(['a <!-- b', 'c']), { lines: ['a ', ''], endsInComment: true });
});

test('a link definition is hidden however it is spread over lines', () => {
  const definitions = [
    `[//]: # (${ORDER})`,
    `> [//]: # (${ORDER})`,
    `- [a\\]b]: # "${ORDER}"`,
    `[a]: <b c> "${ORDER}"`,
    `[a]: # "x\n${ORDER}"`,
    `[//]: #\n(${ORDER})`,
    `[x\n${ORDER}]: #`,
    `[^a b]: # (${ORDER})`,
    `[a<!-- x\n-->\n${ORDER}]: #`,
  ];
  for (const text of definitions) {
    assert.ok(!shown(`Kiln.\n\n${text}\n\nMore.`).includes(ORDER), text);
    assert.ok(shown(`Kiln.\n\n${text}\n\nMore.`).endsWith('\n\nMore.'), text);
  }
});

test('links in a sentence and the end of a code block are kept', () => {
  for (const text of ['[Kiln](https://example.com) fires pots.\nSee [docs][1].', 'Set `a[0]: 1` first.']) {
    assert.equal(shown(text), text);
  }
  assert.equal(shown('```ts\n[key]: 1\n```\nText.'), '```ts\n\n```\nText.');
});
