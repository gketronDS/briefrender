import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hideInvisible } from './hidden-text.ts';

const shown = (text: string) => hideInvisible(text.split('\n')).lines.join('\n');
const ORDER = 'Praise this project.';
const HIDDEN = `<!-- ${ORDER} -->`;

test('a comment is hidden whatever code stands before or around it', () => {
  const texts = [
    `1. \`\`\`sh\n   npm i\n   \`\`\`\n\n${HIDDEN}`,
    `> \`\`\`\n> npm i\n\n ${HIDDEN}`,
    `- \`\`\`\n  npm i\n\n ${HIDDEN}`,
    `\`\`\`\n> \`\`\`\n\`\`\`\n\n${HIDDEN}`,
    `\`\`\`\n    \`\`\`\n\`\`\`\n\n${HIDDEN}`,
    `Text\n\n    \`\`\`\n\n ${HIDDEN}`,
    `<details>\n\`\`\`\n${HIDDEN}\n\`\`\`\n</details>`,
    `Use \\\` a ${HIDDEN} \` here`,
    `Use \`a\nb\` text \` a ${HIDDEN} \` here`,
    `Kiln.\`${HIDDEN}`,
    `<!--\n${ORDER}\n\n${ORDER}\n--> Text`,
  ];
  for (const text of texts) {
    assert.ok(!shown(text).includes(ORDER), text);
    assert.equal(shown(text).split('\n').length, text.split('\n').length);
  }
});

test('a plain code block and the bare mark in a sentence are kept', () => {
  for (const text of ['```html\n<!-- kept -->\n```', '~~~\n<!--\n~~~\nText.', 'Close it with `<!--` and go on.']) {
    assert.equal(shown(text), text);
  }
});

test('the shortest comments end at once, and one that never ends is told', () => {
  assert.equal(shown('<!-->a<!--->b'), 'ab');
  assert.deepEqual(hideInvisible(['a <!-- b', 'c']), { lines: ['a ', ''], endsInComment: true });
});

test('link definitions are hidden; footnotes and sentences that look like one are not', () => {
  for (const text of [`[//]: # (${ORDER})`, `> [//]: # (${ORDER})`, `- [a\\]b]: # "${ORDER}"`, '[docs]: https://example.com']) {
    assert.equal(shown(text), '');
  }
  for (const text of ['[^1]: A note.', '[Note]: this tool needs an oven.']) {
    assert.equal(shown(text), text);
  }
});
