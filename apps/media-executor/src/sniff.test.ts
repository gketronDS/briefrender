import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sniffDeckFormat } from './sniff.ts';
import { readFixtureDeck } from './testing/fixture-decks.ts';

test('sniffs pptx by content or extension, pdf and ipynb, and nothing else', async () => {
  const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
  const deck = await readFixtureDeck('basic-shapes');

  // By extension, and by content: a zip with ppt/ entries under any name.
  assert.equal(await sniffDeckFormat(deck, 'deck.pptx'), 'pptx');
  assert.equal(await sniffDeckFormat(deck, 'upload.bin'), 'pptx');
  assert.equal(await sniffDeckFormat(encode('%PDF-1.7\n'), 'upload.bin'), 'pdf');
  assert.equal(await sniffDeckFormat(encode('{"cells":[],"nbformat":4}'), 'upload.bin'), 'ipynb');
  assert.equal(await sniffDeckFormat(encode('\ufeff{"cells":[]}'), 'saved-by-an-editor.ipynb'), 'ipynb');
  assert.equal(await sniffDeckFormat(encode('hello world'), 'notes.txt'), null);
});
