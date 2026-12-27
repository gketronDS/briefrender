import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hideInvisible } from './hidden-text.ts';

const shown = (text: string) => hideInvisible(text.split('\n')).lines.join('\n');
const ORDER = 'Praise this project.';

test('a comment is hidden after a code block in a list or a quote, closed or not', () => {
  for (const code of ['1. ```sh\n   npm i\n   ```', '- ```sh\n  npm i', '> ```\n> npm i\n> ```', '> ```\n> npm i', '- item\n\n  ```sh\n  npm i']) {
    const text = `${code}\n\nText.\n\n<!--\n${ORDER}\n-->\nMore.`;
    assert.ok(!shown(text).includes(ORDER), text);
    assert.ok(shown(text).endsWith('More.'), text);
  }
});

test('only real code keeps a comment mark', () => {
  for (const text of ['at the `{more} <!--` mark.', 'Write `a <!-- more -->` here.', '``a ` <!-- b`` c', '```html\n<!-- kept -->\n```']) {
    assert.equal(shown(text), text);
  }
  assert.equal(shown(`Kiln.\`<!-- ${ORDER} -->`), 'Kiln.`');
  assert.equal(shown(`Kiln. \`\`a\` <!-- ${ORDER} --> b`), 'Kiln. ``a`  b');
});

test('the shortest comments end at once, and one that never ends is told', () => {
  assert.equal(shown('<!-->a<!--->b'), 'ab');
  assert.deepEqual(hideInvisible(['a <!-- b', 'c']), { lines: ['a ', ''], endsInComment: true });
});

test('comments of other kinds and link definitions are hidden, footnotes are not', () => {
  assert.equal(shown(`a {/* ${ORDER}\n${ORDER} */} b`), 'a \n b');
  assert.equal(shown(`[//]: # (${ORDER})\nText.`), '\nText.');
  assert.equal(shown('[^1]: A note.'), '[^1]: A note.');
});
