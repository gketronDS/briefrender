import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DeckReadError } from '../errors.ts';
import { MAX_XML_PART_BYTES, NS, descendantElements, parseXmlBytes } from './xml.ts';

test('walks very wide and very deep XML without overflowing the stack', () => {
  // (a) Wide: one child holding 300000 empty c:pt elements, each with its index.
  const wideCount = 300_000;
  const widePoints: string[] = [];
  for (let idx = 0; idx < wideCount; idx += 1) {
    widePoints.push(`<c:pt idx="${idx}"/>`);
  }
  const wideXml = `<c:root xmlns:c="${NS.c}"><c:holder>${widePoints.join('')}</c:holder></c:root>`;
  const wideRoot = parseXmlBytes(new TextEncoder().encode(wideXml), 'wide.xml').documentElement;
  assert.ok(wideRoot !== null);
  const wideMatches = descendantElements(wideRoot, NS.c, 'pt');
  assert.equal(wideMatches.length, wideCount);
  assert.equal(wideMatches[0]?.getAttribute('idx'), '0');
  assert.equal(wideMatches.at(-1)?.getAttribute('idx'), String(wideCount - 1));

  // (b) Deep: 100000 c:lvl elements, each nested in the one before. Either it
  // parses and every level is found, or the parser refuses it as invalid XML.
  // A raw RangeError (a stack overflow escaping) is the failure.
  const depth = 100_000;
  const deepXml = `<c:root xmlns:c="${NS.c}">${'<c:lvl>'.repeat(depth)}${'</c:lvl>'.repeat(depth)}</c:root>`;
  let deepRoot;
  try {
    deepRoot = parseXmlBytes(new TextEncoder().encode(deepXml), 'deep.xml').documentElement;
  } catch (error) {
    assert.ok(error instanceof DeckReadError, `expected a DeckReadError, got ${String(error)}`);
    assert.equal(error.code, 'invalid_xml');
    return;
  }
  assert.ok(deepRoot !== null);
  assert.equal(descendantElements(deepRoot, NS.c, 'lvl').length, depth);
});

test('refuses an XML part larger than the limit before parsing it', () => {
  // One byte over the limit. The bytes are all zero, which is not XML at all:
  // if the size check did not come first, the error would be invalid_xml.
  const oversized = new Uint8Array(MAX_XML_PART_BYTES + 1);
  const startedAt = Date.now();
  assert.throws(() => parseXmlBytes(oversized, 'ppt/slides/slide1.xml'), {
    code: 'too_large',
    message: /ppt\/slides\/slide1\.xml.*16 MB/,
  });
  // Refused at once: well under the time it takes to parse 16 MB.
  assert.ok(Date.now() - startedAt < 1000);
});
