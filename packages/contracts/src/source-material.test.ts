import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanSourceText, parseSourceMaterial, readSourceMaterial, splitIntoPassageTexts, tableText } from './source-material.ts';

function validMaterial() {
  return {
    schema_version: 1,
    id: 'src_0123456789abcdef',
    kind: 'repository',
    title: 'Parcel tracker',
    origin: { url: 'https://example.com/parcel', commit: 'a'.repeat(40), read_at: '2026-01-05T10:00:00Z' },
    licence: null,
    passages: [
      {
        id: 'p1',
        kind: 'text',
        section: ['Parcel tracker'],
        text: 'Parcel tracker tells a shop\nwhere each parcel is.',
        source: { kind: 'file', path: 'README.md', commit: 'a'.repeat(40), lines: [1, 2] },
        helps_with: 'what_it_does',
      },
      { id: 'p2', kind: 'text', text: 'It sends one message a day.', source: { kind: 'document', name: 'Guide', locator: 'page 3' } },
    ] as Record<string, unknown>[],
    gaps: [{ place: 'docs/', code: 'limit_reached', reason: 'the folder docs/ was not read' }],
  };
}

function reasonOf(raw: unknown): string {
  const reading = parseSourceMaterial(raw);
  assert.equal(reading.status, 'refused');
  return reading.status === 'refused' ? reading.reason : '';
}

test('valid material is read, from an object and from bytes', () => {
  assert.equal(parseSourceMaterial(validMaterial()).status, 'valid');
  const reading = readSourceMaterial(Buffer.from(JSON.stringify(validMaterial())));
  assert.equal(reading.status, 'valid');
  assert.deepEqual(reading.status === 'valid' && reading.material.passages[1]?.section, []);
});

test('two passages with one id are refused', () => {
  const material = validMaterial();
  material.passages[1] = { ...material.passages[1], id: 'p1' };
  assert.match(reasonOf(material), /"p1" is used more than once/);
});

test('an address that is not https is refused', () => {
  const material = validMaterial();
  material.passages[0] = { ...material.passages[0], url: 'javascript:alert(1)' };
  assert.match(reasonOf(material), /passages\.0\.url: must be an https address/);
});

test('a path that leads out of the repository is refused', () => {
  const material = validMaterial();
  material.passages[0] = { ...material.passages[0], source: { kind: 'file', path: '../secret' } };
  assert.match(reasonOf(material), /passages\.0\.source\.path/);
});

test('more text than the limit is refused', () => {
  const material = validMaterial();
  material.passages = Array.from({ length: 251 }, (_, index) => ({ ...material.passages[1], id: `p${index}`, text: 'x'.repeat(4_000) }));
  assert.match(reasonOf(material), /more than 1000000 characters together/);
});

test('bytes that are no JSON are refused', () => {
  const reading = readSourceMaterial(Buffer.from('{'));
  assert.equal(reading.status, 'refused');
});

test('cleaned text can stand in a passage, and keeps its words and lines', () => {
  const cleaned = cleanSourceText('\nOne\ttab\r\ntwo\u0000 \u202eback\u2028end  \n\n');
  assert.equal(cleaned, 'One    tab\ntwo   back end');
  const material = validMaterial();
  material.passages[0] = { ...material.passages[0], text: cleaned };
  assert.equal(parseSourceMaterial(material).status, 'valid');
});

test('a long text is cut between paragraphs, lines or words, and loses no word', () => {
  const words = Array.from({ length: 200 }, (_, index) => `word${index}`);
  const pieces = splitIntoPassageTexts(words.join(' '), 100);
  assert.ok(pieces.every((piece) => piece.length <= 100));
  assert.deepEqual(pieces.join(' ').split(' '), words);
  assert.deepEqual(splitIntoPassageTexts(`${'a'.repeat(60)}\n\n${'b'.repeat(60)}`, 100), ['a'.repeat(60), 'b'.repeat(60)]);
});

test('a text without a space is cut, never inside a character', () => {
  const pieces = splitIntoPassageTexts('x' + '😀'.repeat(20), 10);
  assert.equal(pieces.join(''), 'x' + '😀'.repeat(20));
  assert.ok(pieces.every((piece) => piece.length <= 10 && Buffer.from(piece).toString() === piece));
});

test('a table becomes one line per row', () => {
  assert.equal(tableText([['Group', 'Mean'], ['A\nB', ' 2.1 ']]), 'Group | Mean\nA B | 2.1');
});

test('many empty lines take no time to clean', { timeout: 5_000 }, () => {
  const lines = '\n'.repeat(200_000);
  assert.equal(cleanSourceText(`${lines}a${lines}b${lines}`).length, 200_002);
});
