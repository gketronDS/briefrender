import assert from 'node:assert/strict';
import { test } from 'node:test';
import { textFrameText } from './text.ts';
import { NS, parseXmlBytes } from './xml.ts';

test('joins paragraphs with \\n, turns a:br into \\v, includes field text and keeps _xHHHH_ escapes', () => {
  const xml =
    `<p:txBody xmlns:p="${NS.p}" xmlns:a="${NS.a}"><a:bodyPr/>` +
    '<a:p><a:r><a:t>a</a:t></a:r><a:br/><a:r><a:t>b</a:t></a:r></a:p>' +
    '<a:p><a:r><a:t>Page </a:t></a:r><a:fld id="{1}" type="slidenum"><a:t>3</a:t></a:fld><a:r><a:t>_x001B_</a:t></a:r></a:p>' +
    '</p:txBody>';
  const txBody = parseXmlBytes(new TextEncoder().encode(xml), 'test.xml').documentElement;
  assert.equal(textFrameText(txBody), 'a\vb\nPage 3_x001B_');
  assert.equal(textFrameText(null), '');
});
