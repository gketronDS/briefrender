import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDeck } from '../../../contracts/src/deck.ts';
import { checkDeckFiles, deckFileReferences } from './deck-files.ts';
import type { FileReference, LocalFile } from './deck-files.ts';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const REFERENCE: FileReference = { path: 'assets/a.png', sha256: HASH_A, mediaType: 'image/png' };
const FILE: LocalFile = { ...REFERENCE, sourcePath: 'job/assets/a.png', sizeBytes: 3 };

// The code and sentence for one reference with some values changed, beside a good file.
function refusalFor(changes: Partial<FileReference>, file: Partial<LocalFile> = {}): string {
  const reference = { ...REFERENCE, ...changes };
  const refusal = checkDeckFiles([reference], [{ ...FILE, path: reference.path, ...file }]);
  return refusal === null ? 'accepted' : `${refusal.code}: ${refusal.message}`;
}

test('lists slide pictures and element pictures once each, and skips those without a path', () => {
  const asset = (path: string | null, sha256: string) => ({ sha256, media_type: 'image/png', path });
  const unit = (id: string, background: unknown) => ({ id, index: 1, kind: 'slide', background });
  const element = (id: string, raster: unknown) => ({ id, kind: 'picture', bbox: { x: 0, y: 0, w: 1, h: 1 }, content_hash: 'x', raster });
  const deck = parseDeck({
    id: 'deck-1',
    source: {},
    units: [unit('u1', asset('assets/b.png', HASH_B)), unit('u2', null), unit('u3', asset(null, HASH_B))],
    elements: { e1: element('e1', asset('assets/a.png', HASH_A)), e2: element('e2', asset('assets/b.png', HASH_B)) },
  });
  assert.deepEqual(deckFileReferences(deck), [{ ...REFERENCE, path: 'assets/b.png', sha256: HASH_B }, REFERENCE]);
});

test('files that are there as described are accepted', () => {
  assert.equal(checkDeckFiles([REFERENCE], [FILE]), null);
  assert.equal(refusalFor({ mediaType: 'application/octet-stream' }, { mediaType: 'application/octet-stream' }), 'accepted');
});

test('a deck file named plan.json, or outside assets, is refused', () => {
  for (const path of ['plan.json', '../x', '/etc/x', 'assets/../plan.json', 'assets', 'assets/x\0']) {
    assert.match(refusalFor({ path }), /^unsafe_file_path: /, path);
  }
});

test('text/html is refused, even when the file says the same', () => {
  assert.match(refusalFor({ mediaType: 'text/html' }, { mediaType: 'text/html' }), /^invalid_document: .*"text\/html"/);
});

test('a type that does not match the bytes is refused', () => {
  assert.match(refusalFor({}, { mediaType: 'application/octet-stream' }), /^invalid_document: .*"assets\/a\.png" is image\/png, but/);
});

test('a missing file is named', () => {
  const refusal = checkDeckFiles([REFERENCE], []);
  assert.deepEqual(refusal, { code: 'file_missing', message: 'The file "assets/a.png", which deck.json names, is missing.' });
});

test('another hash is file_changed, and a hash that is none is refused', () => {
  assert.match(refusalFor({}, { sha256: HASH_B }), /^file_changed: .*"assets\/a\.png"/);
  assert.match(refusalFor({ sha256: 'A' }, { sha256: 'A' }), /^invalid_document: /);
});

test('one path with two hashes is refused', () => {
  const refusal = checkDeckFiles([REFERENCE, { ...REFERENCE, sha256: HASH_B }], [FILE]);
  assert.match(refusal?.message ?? '', /two different hashes for the file "assets\/a\.png"/);
});

test('a file that is listed twice is refused, in either order', () => {
  const other = { ...FILE, sha256: HASH_B };
  const unrelated = { ...FILE, path: 'assets/b.png' };
  for (const files of [[FILE, other], [other, FILE], [unrelated, FILE, FILE]]) {
    const refusal = checkDeckFiles([REFERENCE], files);
    assert.deepEqual(refusal, { code: 'invalid_document', message: 'The file "assets/a.png" is listed twice, so it is not clear which one to save.' });
  }
});
