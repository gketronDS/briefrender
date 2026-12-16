import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFixtureDeck } from '../testing/fixture-decks.ts';
import { makeStoredZip } from '../testing/stored-zip.ts';
import { readRelationships, relationshipsPartName, resolveTarget } from './relationships.ts';
import { parseXmlBytes } from './xml.ts';
import { openPptxPackage } from './zip.ts';

test('rejects bytes that are not a zip archive', async () => {
  const notAZip = new TextEncoder().encode('not a zip file');
  await assert.rejects(openPptxPackage(notAZip), {
    code: 'not_a_zip',
    message: 'Invalid PPTX file: not a valid ZIP archive',
  });
});

test('rejects a declared decompressed total of 500000000 bytes or more', async () => {
  // The data is tiny; only the size fields claim 2 x 250 MB, which is exactly the limit.
  const zip = makeStoredZip([
    { name: 'ppt/media/a.bin', data: 'a', declaredSize: 250_000_000 },
    { name: 'ppt/media/b.bin', data: 'b', declaredSize: 250_000_000 },
  ]);
  await assert.rejects(openPptxPackage(zip), {
    code: 'too_large',
    message: 'Decompressed size 500000000 exceeds limit',
  });
});

test('rejects entry names containing ".." or starting with "/"', async () => {
  const traversal = makeStoredZip([{ name: 'ppt/media/a..png', data: 'x' }]);
  await assert.rejects(openPptxPackage(traversal), {
    code: 'unsafe_path',
    message: 'Path traversal in zip: ppt/media/a..png',
  });

  const absolute = makeStoredZip([{ name: '/ppt/x.xml', data: '<x/>' }]);
  await assert.rejects(openPptxPackage(absolute), {
    code: 'unsafe_path',
    message: 'Absolute path in zip: /ppt/x.xml',
  });
});

test('rejects DOCTYPE or ENTITY in the first 2048 bytes of .xml and .rels parts, in any letter case', async () => {
  const doctypeXml = makeStoredZip([{ name: 'a.xml', data: '<?xml version="1.0"?><!DocType x><x/>' }]);
  await assert.rejects(openPptxPackage(doctypeXml), {
    code: 'forbidden_xml',
    message: 'DOCTYPE declaration in a.xml',
  });

  const entityRels = makeStoredZip([{ name: '_rels/.rels', data: '<!ENTITY e "x"><Relationships/>' }]);
  await assert.rejects(openPptxPackage(entityRels), {
    code: 'forbidden_xml',
    message: 'ENTITY declaration in _rels/.rels',
  });

  // The guard only looks at XML parts: the same bytes in a media file are just bytes.
  const mediaText = '<!DocType x><!ENTITY e "x">';
  const media = makeStoredZip([{ name: 'ppt/media/a.png', data: mediaText }]);
  const pkg = await openPptxPackage(media);
  assert.equal(new TextDecoder().decode(pkg.parts.get('ppt/media/a.png')), mediaText);
});

test('rejects an entry that inflates to a size other than the one declared', async () => {
  const zip = makeStoredZip([{ name: 'ppt/media/big.bin', data: new Uint8Array(10_000), deflate: true, declaredSize: 100 }]);
  await assert.rejects(openPptxPackage(zip), { code: 'corrupt_zip' });
});

test('exposes every part of a fixture deck by its zip name', async () => {
  const pkg = await openPptxPackage(await readFixtureDeck('basic-shapes'));
  assert.ok(pkg.parts.has('ppt/presentation.xml'));
  assert.ok(pkg.parts.has('[Content_Types].xml'));
  assert.ok(pkg.parts.has('ppt/slides/slide3.xml'));
  // Names are zip entry names: no leading slash.
  assert.ok(!pkg.parts.has('/ppt/presentation.xml'));
});

test('resolves relative, absolute and external relationship targets', async () => {
  assert.equal(resolveTarget('ppt/slides/slide1.xml', '../media/image1.png'), 'ppt/media/image1.png');
  assert.equal(resolveTarget('ppt/slides/slide1.xml', '/ppt/charts/chart1.xml'), 'ppt/charts/chart1.xml');
  assert.equal(resolveTarget('', 'ppt/presentation.xml'), 'ppt/presentation.xml');
  assert.equal(relationshipsPartName(''), '_rels/.rels');
  assert.equal(relationshipsPartName('ppt/slides/slide1.xml'), 'ppt/slides/_rels/slide1.xml.rels');

  const slideRels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/a/../b" TargetMode="External"/>' +
    '</Relationships>';
  const pkg = await openPptxPackage(makeStoredZip([{ name: 'ppt/slides/_rels/slide1.xml.rels', data: slideRels }]));
  const relationships = readRelationships(pkg, 'ppt/slides/slide1.xml');
  assert.deepEqual(relationships, [
    {
      id: 'rId1',
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
      target: 'ppt/media/image1.png',
      external: false,
    },
    {
      id: 'rId2',
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
      target: null,
      external: true,
    },
  ]);
  assert.deepEqual(readRelationships(pkg, 'ppt/slides/slide2.xml'), []);
});

test('a damaged central directory is not a zip archive, as in the reference', async () => {
  const zip = makeStoredZip([
    { name: 'a.xml', data: '<a/>' },
    { name: 'b.xml', data: '<b/>' },
  ]);
  // The second central-directory record starts after the first one (46-byte
  // header plus its 5-byte name). Break its signature `PK\x01\x02`.
  const directoryOffset = Buffer.from(zip).readUInt32LE(zip.length - 22 + 16);
  const secondRecordOffset = directoryOffset + 46 + 'a.xml'.length;
  zip[secondRecordOffset + 2] = 0x09;
  await assert.rejects(openPptxPackage(zip), {
    code: 'not_a_zip',
    message: 'Invalid PPTX file: not a valid ZIP archive',
  });
});

test('rejects an entry whose bytes do not match its checksum', async () => {
  const zip = makeStoredZip([{ name: 'ppt/media/a.bin', data: 'hello' }]);
  // Flip one bit in the stored data (30-byte local header, then the name).
  zip[30 + 'ppt/media/a.bin'.length] ^= 0x01;
  await assert.rejects(openPptxPackage(zip), {
    code: 'corrupt_zip',
    message: 'Invalid PPTX file: ppt/media/a.bin is damaged',
  });
});

test('rejects a backslash in an entry name', async () => {
  const zip = makeStoredZip([{ name: 'ppt\\x.xml', data: '<x/>' }]);
  await assert.rejects(openPptxPackage(zip), { code: 'unsafe_path' });
});

test('refuses malformed XML and a DOCTYPE the 2048-byte scan cannot see', () => {
  const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
  assert.throws(() => parseXmlBytes(encode('<a><b></a>'), 'ppt/slides/slide1.xml'), {
    code: 'invalid_xml',
    message: 'Invalid XML in ppt/slides/slide1.xml',
  });
  const lateDoctype = `<!--${'x'.repeat(3000)}--><!DOCTYPE x><x/>`;
  assert.throws(() => parseXmlBytes(encode(lateDoctype), 'a.xml'), {
    code: 'invalid_xml',
    message: 'Invalid XML in a.xml: a document type declaration is not allowed',
  });
});
