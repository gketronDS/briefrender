import assert from 'node:assert/strict';
import { test } from 'node:test';
import { documentText } from './document-text.ts';
import { ORIGINAL_MEDIA_TYPE, checkOriginal } from './original-file.ts';
import type { OriginalFile } from './original-file.ts';
import { MAX_FILE_BYTES } from './prepare-version.ts';

const HASH = 'a'.repeat(64);
const ORIGINAL: OriginalFile = {
  path: 'review.pptx', sourcePath: 'job/review.pptx', sha256: HASH, sizeBytes: 3, mediaType: 'application/octet-stream', fileName: 'review.pptx',
};

function deckText(source: unknown): string {
  return documentText({ id: 'deck-1', source });
}

function check(source: unknown, changes: Partial<OriginalFile> = {}): string {
  const result = checkOriginal(deckText(source), { ...ORIGINAL, ...changes });
  return result.status === 'refused' ? `${result.refusal.code}: ${result.refusal.message}` : 'accepted';
}

const POWERPOINT = { format: 'pptx', filename: 'review.pptx', sha256: HASH };

test('the file that the deck was read from is accepted, as a PowerPoint file', () => {
  assert.deepEqual(checkOriginal(deckText(POWERPOINT), ORIGINAL), { status: 'accepted', file: { ...ORIGINAL, mediaType: ORIGINAL_MEDIA_TYPE } });
});

test('another file is refused in one sentence', () => {
  const sentence = 'original_mismatch: The file "review.pptx" is not the PowerPoint file this deck was read from, so it was not saved.';
  assert.equal(check(POWERPOINT, { sha256: 'b'.repeat(64) }), sentence);
  assert.equal(check({ format: 'pptx' }), sentence);
});

test('a deck that was not read from PowerPoint takes no original', () => {
  for (const source of [{ format: 'brief', sha256: HASH }, { sha256: HASH }, undefined, null]) {
    assert.equal(check(source), 'original_mismatch: This deck was not read from a PowerPoint file, so no original can be saved with it.');
  }
});

test('a file name has 1 to 255 characters and is no path', () => {
  assert.equal(check(POWERPOINT, { fileName: 'é'.repeat(255) }), 'accepted');
  for (const fileName of ['', ' ', '\u200d', '\u3164', 'x'.repeat(256), 'a\0', 'a\ud800', '../x.pptx', 'C:\\x.pptx', '..']) {
    assert.match(check(POWERPOINT, { fileName }), /^invalid_name: /, fileName);
  }
});

test('a file name takes no control or format character, because it goes into a download', () => {
  for (const character of ['\r\n', '\t', '\u0085', '\u200b', '\u202e', '\u2028', '\u2029', '\ufeff']) {
    const message = check(POWERPOINT, { fileName: `a${character}b.pptx` });
    assert.match(message, /^invalid_name: The file name "a\\.+b\.pptx" cannot be saved: /);
  }
  for (const fileName of ['会議 é.pptx', '😀 (1).pptx', 'می\u200cخواهم.pptx', '👨\u200d👩\u200d👧.pptx']) {
    assert.equal(check(POWERPOINT, { fileName }), 'accepted');
  }
});

test('a file of more than 2 GB is refused', () => {
  assert.equal(check(POWERPOINT, { sizeBytes: MAX_FILE_BYTES }), 'accepted');
  assert.match(check(POWERPOINT, { sizeBytes: MAX_FILE_BYTES + 1 }), /^too_large: The file "review\.pptx" is larger than 2 GB/);
});
