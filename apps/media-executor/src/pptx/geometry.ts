// Where a shape sits on its slide. Positions and sizes in the XML are EMU
// (English Metric Units: 914400 per inch, 12700 per point). A placeholder may
// leave them out and inherit them from its layout, and the layout from its
// master, exactly as python-pptx reports `shape.left` and friends
// (ppx:shapes/placeholder.py:96-126,151-158,225-247, ppx:shapes/shapetree.py:723-750).
// The reference then divides by the slide size (dp:66-77).
import type { Document, Element } from '@xmldom/xmldom';
import type { BBox } from '../../../../packages/contracts/src/deck.ts';
import { DeckReadError } from '../errors.ts';
import { parsePythonFloat, parsePythonInt } from './python-compat.ts';
import { NS, allChildElements, firstChildElement } from './xml.ts';

export interface EmuBox {
  left: number | null;
  top: number | null;
  width: number | null;
  height: number | null;
}

type BoxField = keyof EmuBox;

// The order python-pptx evaluates them in (dp:73-76).
const BOX_FIELDS: readonly BoxField[] = ['left', 'top', 'width', 'height'];

// The child elements of a shape tree that python-pptx counts as shapes
// (ppx:oxml/shapes/groupshape.py:34-41). Anything else, `mc:AlternateContent`
// included, is not a shape and is not counted.
const SHAPE_TAGS = new Set<string>(['sp', 'grpSp', 'graphicFrame', 'cxnSp', 'pic', 'contentPart']);

// Every value `p:ph@type` may take (ST_PlaceholderType). python-pptx refuses
// any other value when it reads the attribute.
const PLACEHOLDER_TYPES = new Set<string>([
  'title', 'body', 'ctrTitle', 'subTitle', 'dt', 'sldNum', 'ftr', 'hdr',
  'obj', 'chart', 'tbl', 'clipArt', 'dgm', 'media', 'sldImg', 'pic',
]);

// Which master placeholder type a layout placeholder of each type inherits
// from (ppx:shapes/placeholder.py:225-247). `hdr` and `sldImg` are not in
// python-pptx's table, so looking them up raises KeyError there.
const MASTER_TYPE_FOR_LAYOUT_TYPE = new Map<string, string>([
  ['body', 'body'], ['chart', 'body'], ['clipArt', 'body'], ['dgm', 'body'],
  ['media', 'body'], ['obj', 'body'], ['pic', 'body'], ['subTitle', 'body'],
  ['tbl', 'body'], ['ctrTitle', 'title'], ['title', 'title'],
  ['dt', 'dt'], ['ftr', 'ftr'], ['sldNum', 'sldNum'],
]);

// EMU per unit for a "universal measure" such as `1.5in` (ppx:oxml/simpletypes.py:726-740).
const EMU_PER_UNIT = new Map<string, number>([
  ['mm', 36000], ['cm', 360000], ['in', 914400], ['pt', 12700], ['pc', 152400], ['pi', 152400],
]);

// --- shapes and placeholders -----------------------------------------------

// The shape elements directly inside a shape tree (`p:spTree`), in document order.
export function topLevelShapes(spTree: Element): Element[] {
  return allChildElements(spTree).filter((child) => child.namespaceURI === NS.p && SHAPE_TAGS.has(child.localName ?? ''));
}

// The `p:spTree` of a slide, layout, master or notes part: `p:cSld/p:spTree`.
// `partDescription` names the part in the message, for example `slide 2 (ppt/slides/slide2.xml)`.
export function shapeTreeOf(part: Document, partDescription: string): Element {
  const root = part.documentElement;
  const commonSlideData = root === null ? null : firstChildElement(root, NS.p, 'cSld');
  const spTree = commonSlideData === null ? null : firstChildElement(commonSlideData, NS.p, 'spTree');
  if (spTree === null) {
    throw new DeckReadError('invalid_xml', `Invalid XML in ${partDescription}: no p:cSld/p:spTree`);
  }
  return spTree;
}

// The shape's `p:ph`, or null when it is not a placeholder. python-pptx looks
// only under the shape's first child (`./*[1]/p:nvPr/p:ph`, ppx:oxml/shapes/shared.py:93-98).
export function placeholderOf(shape: Element): Element | null {
  const nonVisualProperties = allChildElements(shape)[0];
  if (nonVisualProperties === undefined) {
    return null;
  }
  const nvPr = firstChildElement(nonVisualProperties, NS.p, 'nvPr');
  return nvPr === null ? null : firstChildElement(nvPr, NS.p, 'ph');
}

// `p:ph@type`, `obj` when absent.
export function placeholderType(ph: Element): string {
  const type = ph.getAttribute('type') ?? 'obj';
  if (!PLACEHOLDER_TYPES.has(type)) {
    throw new DeckReadError('invalid_xml', `placeholder type "${type}" is not a placeholder type`);
  }
  return type;
}

// `p:ph@idx`, 0 when absent, read with Python's int().
function placeholderIdx(ph: Element): number {
  const rawIdx = ph.getAttribute('idx');
  if (rawIdx === null) {
    return 0;
  }
  const idx = parsePythonInt(rawIdx);
  if (idx === 'not_an_int') {
    throw new DeckReadError('invalid_xml', `placeholder idx "${rawIdx}" is not an integer`);
  }
  return idx;
}

function isElementNamed(element: Element, localName: string): boolean {
  return element.namespaceURI === NS.p && element.localName === localName;
}

// --- a shape's own position --------------------------------------------------

// The shape's own position and size, each null when the XML leaves it out.
// `p:sp`, `p:cxnSp` and `p:pic` keep it in `p:spPr/a:xfrm`, a group in
// `p:grpSpPr/a:xfrm`, and a graphic frame in its own `p:xfrm`.
export function ownEmuBox(shape: Element): EmuBox {
  const xfrm = transformOf(shape);
  if (xfrm === null) {
    return { left: null, top: null, width: null, height: null };
  }
  const offset = firstChildElement(xfrm, NS.a, 'off');
  const extent = firstChildElement(xfrm, NS.a, 'ext');
  return {
    left: offset === null ? null : readCoordinate(offset, 'x'),
    top: offset === null ? null : readCoordinate(offset, 'y'),
    width: extent === null ? null : readSize(extent, 'cx'),
    height: extent === null ? null : readSize(extent, 'cy'),
  };
}

function transformOf(shape: Element): Element | null {
  const tag = shape.localName ?? '';
  if (tag === 'graphicFrame') {
    return requiredChild(shape, NS.p, 'xfrm');
  }
  if (tag === 'grpSp') {
    return firstChildElement(requiredChild(shape, NS.p, 'grpSpPr'), NS.a, 'xfrm');
  }
  if (tag === 'sp' || tag === 'cxnSp' || tag === 'pic') {
    return firstChildElement(requiredChild(shape, NS.p, 'spPr'), NS.a, 'xfrm');
  }
  throw new DeckReadError('unsupported_content', `a p:${tag} has no position`);
}

// python-pptx declares these children "one and only one": reading a shape
// without them raises.
function requiredChild(parent: Element, ns: string, localName: string): Element {
  const child = firstChildElement(parent, ns, localName);
  if (child === null) {
    throw new DeckReadError('invalid_xml', `p:${parent.localName ?? ''} has no ${localName}`);
  }
  return child;
}

// `a:off@x` or `@y` (ST_Coordinate): an integer, or a universal measure when
// the text contains `i`, `m` or `p` (ppx:oxml/simpletypes.py:300-305).
function readCoordinate(offset: Element, attributeName: string): number {
  const rawValue = requiredAttribute(offset, attributeName);
  const isUniversalMeasure = /[imp]/.test(rawValue);
  const value = isUniversalMeasure ? universalMeasureEmu(rawValue) : parsePythonInt(rawValue);
  return checkedEmu(value, offset, attributeName, rawValue);
}

// `a:ext@cx` or `@cy` (ST_PositiveCoordinate): an integer, read with int().
function readSize(extent: Element, attributeName: string): number {
  const rawValue = requiredAttribute(extent, attributeName);
  return checkedEmu(parsePythonInt(rawValue), extent, attributeName, rawValue);
}

function requiredAttribute(element: Element, attributeName: string): string {
  const rawValue = element.getAttribute(attributeName);
  if (rawValue === null) {
    throw new DeckReadError('invalid_xml', `a:${element.localName ?? ''} has no ${attributeName}`);
  }
  return rawValue;
}

// A value python-pptx could not read (not a number, or a number too large for
// a float when the reference divides it) fails the deck as it does there.
function checkedEmu(value: number | 'not_an_int' | 'not_a_measure', element: Element, attributeName: string, rawValue: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new DeckReadError('invalid_xml', `a:${element.localName ?? ''} ${attributeName}="${rawValue}" is not a position in EMU`);
  }
  // Python's int has no negative zero: "-0" reads as 0.
  return value === 0 ? 0 : value;
}

// `1.5in` and the like: Python's `int(round(float(number) * multiplier))`.
// The unit is the last two characters, and Python's round() rounds halves to even.
function universalMeasureEmu(rawValue: string): number | 'not_a_measure' {
  const multiplier = EMU_PER_UNIT.get(rawValue.slice(-2));
  const quantity = parsePythonFloat(rawValue.slice(0, -2));
  if (multiplier === undefined || quantity === 'not_a_float' || !Number.isFinite(quantity)) {
    return 'not_a_measure';
  }
  return roundHalfToEven(quantity * multiplier);
}

function roundHalfToEven(value: number): number {
  const floor = Math.floor(value);
  const fraction = value - floor;
  if (fraction < 0.5) {
    return floor;
  }
  if (fraction > 0.5) {
    return floor + 1;
  }
  return floor % 2 === 0 ? floor : floor + 1;
}

// --- inherited position --------------------------------------------------------

// The position python-pptx reports. Only slide placeholders that are `p:sp`
// or `p:pic` inherit, and each of the four values separately: a value the
// shape has itself wins; otherwise the layout placeholder with the same idx
// gives it (its own value, or else its master's). Null when nothing gives it.
export function effectiveEmuBox(shape: Element, layout: Document | null, master: Document | null): EmuBox {
  const ownBox = ownEmuBox(shape);
  const ph = placeholderOf(shape);
  const inherits = ph !== null && (isElementNamed(shape, 'sp') || isElementNamed(shape, 'pic'));
  if (ph === null || !inherits) {
    return ownBox;
  }

  const effectiveBox: EmuBox = { ...ownBox };
  for (const field of BOX_FIELDS) {
    if (effectiveBox[field] === null) {
      effectiveBox[field] = layoutPlaceholderValue(placeholderIdx(ph), field, layout, master);
    }
  }
  return effectiveBox;
}

function layoutPlaceholderValue(idx: number, field: BoxField, layout: Document | null, master: Document | null): number | null {
  const layoutPlaceholder = layout === null ? null : findLayoutPlaceholder(layout, idx);
  if (layoutPlaceholder === null) {
    return null;
  }
  const ownValue = ownEmuBox(layoutPlaceholder)[field];
  // Only a layout `p:sp` placeholder inherits from the master; a layout
  // picture or graphic frame placeholder reports its own value only.
  if (ownValue !== null || !isElementNamed(layoutPlaceholder, 'sp')) {
    return ownValue;
  }
  const layoutPh = placeholderOf(layoutPlaceholder) as Element;
  const masterType = MASTER_TYPE_FOR_LAYOUT_TYPE.get(placeholderType(layoutPh));
  if (masterType === undefined) {
    throw new DeckReadError(
      'unsupported_content',
      `a layout placeholder of type "${placeholderType(layoutPh)}" has no master placeholder to inherit from`,
    );
  }
  const masterPlaceholder = master === null ? null : findMasterPlaceholder(master, masterType);
  return masterPlaceholder === null ? null : ownEmuBox(masterPlaceholder)[field];
}

// The first placeholder shape on the layout whose idx matches (LayoutPlaceholders.get).
function findLayoutPlaceholder(layout: Document, idx: number): Element | null {
  for (const shape of topLevelShapes(shapeTreeOf(layout, 'the slide layout'))) {
    const ph = placeholderOf(shape);
    if (ph !== null && placeholderIdx(ph) === idx) {
      return shape;
    }
  }
  return null;
}

// The first placeholder on the master with this type (MasterPlaceholders.get).
// python-pptx reads `ph_type` from each placeholder in turn, which only its
// `p:sp` placeholder class has: reaching any other kind first raises there.
function findMasterPlaceholder(master: Document, type: string): Element | null {
  for (const shape of topLevelShapes(shapeTreeOf(master, 'the slide master'))) {
    const ph = placeholderOf(shape);
    if (ph === null) {
      continue;
    }
    if (!isElementNamed(shape, 'sp')) {
      throw new DeckReadError('unsupported_content', `the slide master has a p:${shape.localName ?? ''} placeholder`);
    }
    if (placeholderType(ph) === type) {
      return shape;
    }
  }
  return null;
}

// --- normalising -------------------------------------------------------------

// Position and size as fractions of the slide: `(value ?? 0) / total`, and 0
// when the slide size is 0 (or unknown), as the reference does (dp:66-77).
export function normalizedBBox(box: EmuBox, slideWidthEmu: number, slideHeightEmu: number): BBox {
  return {
    x: fractionOf(box.left, slideWidthEmu),
    y: fractionOf(box.top, slideHeightEmu),
    w: fractionOf(box.width, slideWidthEmu),
    h: fractionOf(box.height, slideHeightEmu),
  };
}

function fractionOf(value: number | null, total: number): number {
  if (total === 0) {
    return 0;
  }
  return (value ?? 0) / total;
}
