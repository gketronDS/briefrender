import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Document, Element } from '@xmldom/xmldom';
import { effectiveEmuBox, normalizedBBox } from './geometry.ts';
import { NS, childElements, parseXmlBytes } from './xml.ts';

const NAMESPACES = `xmlns:p="${NS.p}" xmlns:a="${NS.a}"`;

// A slide, layout or master part (root element name `rootName`) whose shape
// tree holds the given shapes.
function partWithShapes(rootName: string, shapesXml: string): Document {
  const xml = `<p:${rootName} ${NAMESPACES}><p:cSld><p:spTree>${shapesXml}</p:spTree></p:cSld></p:${rootName}>`;
  return parseXmlBytes(new TextEncoder().encode(xml), `${rootName}.xml`);
}

// A placeholder p:sp. `phAttributes` go on p:ph; `xfrm` is the position in
// EMU, or null for a placeholder with no position of its own.
function placeholderShape(id: number, phAttributes: string, xfrm: [number, number, number, number] | null): string {
  const xfrmXml =
    xfrm === null ? '' : `<a:xfrm><a:off x="${xfrm[0]}" y="${xfrm[1]}"/><a:ext cx="${xfrm[2]}" cy="${xfrm[3]}"/></a:xfrm>`;
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Placeholder ${id}"/><p:cNvSpPr/><p:nvPr><p:ph ${phAttributes}/></p:nvPr></p:nvSpPr>` +
    `<p:spPr>${xfrmXml}</p:spPr></p:sp>`
  );
}

// The n-th (0-based) top-level p:sp of a part.
function shapeAt(part: Document, n: number): Element {
  const root = part.documentElement as Element;
  const cSld = childElements(root, NS.p, 'cSld')[0] as Element;
  const spTree = childElements(cSld, NS.p, 'spTree')[0] as Element;
  return childElements(spTree, NS.p, 'sp')[n] as Element;
}

test('normalises EMU by the slide size and gives zeros when the size is unknown', () => {
  const box = { left: 914400, top: 685800, width: 3657600, height: 685800 };
  assert.deepEqual(normalizedBBox(box, 9144000, 6858000), { x: 0.1, y: 0.1, w: 0.4, h: 0.1 });
  assert.deepEqual(normalizedBBox(box, 0, 0), { x: 0, y: 0, w: 0, h: 0 });
  const emptyBox = { left: null, top: null, width: null, height: null };
  assert.deepEqual(normalizedBBox(emptyBox, 9144000, 6858000), { x: 0, y: 0, w: 0, h: 0 });
});

test('a placeholder without its own position inherits from the layout by idx, then from the master by type', () => {
  const master = partWithShapes(
    'sldMaster',
    placeholderShape(2, 'type="title"', [100, 200, 300, 400]) + placeholderShape(3, 'type="body" idx="1"', [1, 2, 3, 4]),
  );
  const layout = partWithShapes(
    'sldLayout',
    placeholderShape(2, 'type="ctrTitle"', null) + placeholderShape(3, 'idx="1"', [10, 20, 30, 40]),
  );
  const slide = partWithShapes(
    'sld',
    placeholderShape(2, 'type="ctrTitle"', null) +
      placeholderShape(3, 'idx="1"', null) +
      placeholderShape(4, 'type="ctrTitle"', [5, 6, 7, 8]),
  );

  // ctrTitle: no position on the slide (idx 0) or on the layout's idx 0, so
  // the layout placeholder's type maps to the master's `title`.
  assert.deepEqual(effectiveEmuBox(shapeAt(slide, 0), layout, master), { left: 100, top: 200, width: 300, height: 400 });
  // idx 1: the layout placeholder with idx 1 has its own position, which wins.
  assert.deepEqual(effectiveEmuBox(shapeAt(slide, 1), layout, master), { left: 10, top: 20, width: 30, height: 40 });
  // A slide placeholder with its own position keeps it.
  assert.deepEqual(effectiveEmuBox(shapeAt(slide, 2), layout, master), { left: 5, top: 6, width: 7, height: 8 });
});
