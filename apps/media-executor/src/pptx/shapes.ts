// One top-level slide shape to one Deck element, or to none, following the
// reference's `_element_for_shape` (dp:255-310) step by step: the position
// first, then the shape id, then chart, picture, table and text, in that order.
// Private to this folder: build-deck.ts is the only caller.
import type { Document, Element } from '@xmldom/xmldom';
import type { AssetRef, BBox } from '../../../../packages/contracts/src/deck.ts';
import { DeckReadError } from '../errors.ts';
import { assetRefFor, isRecognisedImage, sha256Hex, sniffMediaType } from './assets.ts';
import { chartPartContentHash, MAX_CHART_POINTS, readChartDigest } from './chart.ts';
import type { NativeChartDigest } from './chart.ts';
import { effectiveEmuBox, normalizedBBox, ownEmuBox, placeholderOf, placeholderType } from './geometry.ts';
import type { EmuBox } from './geometry.ts';
import { parsePythonInt, pythonStrip } from './python-compat.ts';
import type { Relationship } from './relationships.ts';
import { textFrameText } from './text.ts';
import { NS, allChildElements, childElements, firstChildElement, parseXmlBytes } from './xml.ts';
import type { PptxPackage } from './zip.ts';

const CHART_GRAPHIC_DATA_URI = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const TABLE_GRAPHIC_DATA_URI = 'http://schemas.openxmlformats.org/drawingml/2006/table';

// What a shape needs to know about its slide and deck.
export interface SlideContext {
  pkg: PptxPackage;
  slideNumber: number;
  // The slide's relationships by id. Relationships whose target part is not
  // in the zip are left out, as python-pptx drops them when it opens a deck.
  relationshipsById: ReadonlyMap<string, Relationship>;
  // The slide's layout and master. Loaded only when a placeholder needs to
  // inherit its position, which is the only time python-pptx reads them.
  placeholderParents: () => { layout: Document; master: Document };
  slideWidthEmu: number;
  slideHeightEmu: number;
  // Pictures to write once the whole deck has been read, by their asset path.
  // Nothing is written while the deck is read, so a refused deck leaves no files.
  assetsToWrite: Map<string, PendingAsset>;
  // Data points declared by the deck's charts so far (see countChartPoints).
  chartPoints: { declaredSoFar: number };
}

export interface PendingAsset {
  bytes: Uint8Array;
  mediaType: string;
}

// An element as handed to DeckSchema.parse, which fills in every other field.
export interface ElementInput {
  id: string;
  kind: 'text' | 'image' | 'table' | 'chart';
  bbox: BBox;
  z_order: number;
  source_ref: { slide: number; shape_id: number };
  content_hash: string;
  raster?: AssetRef;
  text?: string;
  table?: string[][];
  native_chart?: NativeChartDigest;
}

type ElementBase = Pick<ElementInput, 'id' | 'bbox' | 'z_order' | 'source_ref'>;

// The text of a `p:sp`'s text frame, as python-pptx's `shape.text_frame.text`
// gives it ('' when there is no `p:txBody`). Used for text_context as well.
export function shapeText(sp: Element): string {
  return textFrameText(firstChildElement(sp, NS.p, 'txBody'));
}

export function elementForShape(shape: Element, shapeIndex: number, context: SlideContext): ElementInput | null {
  const shapeLabel = `slide ${context.slideNumber} shape ${shapeIndex}`;
  const tag = shape.localName ?? '';
  if (tag === 'contentPart') {
    // python-pptx has no shape class for ink, so the reference fails on it.
    throw new DeckReadError('unsupported_content', `${shapeLabel}: ink (p:contentPart) is not supported`);
  }

  const emuBox = withShapeLabel(shapeLabel, () => positionOf(shape, context));
  const base: ElementBase = {
    id: `el_${context.slideNumber}_${shapeIndex}`,
    bbox: normalizedBBox(emuBox, context.slideWidthEmu, context.slideHeightEmu),
    // Shape order within the slide (dp:259).
    z_order: shapeIndex - 1,
    source_ref: { slide: context.slideNumber, shape_id: withShapeLabel(shapeLabel, () => readShapeId(shape)) },
  };

  if (tag === 'graphicFrame') {
    const element = withShapeLabel(shapeLabel, () => graphicFrameElement(shape, base, shapeLabel, context));
    if (element?.native_chart !== undefined) {
      countChartPoints(element.native_chart, context.chartPoints);
    }
    return element;
  }
  if (tag === 'pic') {
    return pictureElement(shape, base, shapeLabel, context);
  }
  if (tag === 'sp') {
    withShapeLabel(shapeLabel, () => checkShapeKind(shape));
    return textElement(shape, base);
  }
  // Groups (whose children are ignored) and connectors give no element.
  return null;
}

// --- position and id -------------------------------------------------------------

function positionOf(shape: Element, context: SlideContext): EmuBox {
  const ownBox = ownEmuBox(shape);
  const isInheritingPlaceholder = placeholderOf(shape) !== null && (shape.localName === 'sp' || shape.localName === 'pic');
  const hasMissingValue = Object.values(ownBox).some((value) => value === null);
  if (!isInheritingPlaceholder || !hasMissingValue) {
    return ownBox;
  }
  const { layout, master } = context.placeholderParents();
  return effectiveEmuBox(shape, layout, master);
}

// `cNvPr@id` of the shape's first child (its non-visual properties), read
// with Python's int() as python-pptx does (`int(shape.shape_id)`, dp:260).
function readShapeId(shape: Element): number {
  const nonVisualProperties = allChildElements(shape)[0];
  const cNvPr = nonVisualProperties === undefined ? null : firstChildElement(nonVisualProperties, NS.p, 'cNvPr');
  const rawId = cNvPr?.getAttribute('id') ?? null;
  const shapeId = rawId === null ? 'not_an_int' : parsePythonInt(rawId);
  if (shapeId === 'not_an_int') {
    throw new DeckReadError('invalid_xml', `shape id "${rawId ?? ''}" is not an integer`);
  }
  return shapeId;
}

// --- charts and tables ---------------------------------------------------------

function graphicFrameElement(
  frame: Element,
  base: ElementBase,
  shapeLabel: string,
  context: SlideContext,
): ElementInput | null {
  const graphicData = graphicDataOf(frame);
  const uri = graphicData.getAttribute('uri');
  if (uri === null) {
    // python-pptx requires the attribute; without it the reference fails.
    throw new DeckReadError('invalid_xml', 'graphic frame has no a:graphicData@uri');
  }
  if (uri === CHART_GRAPHIC_DATA_URI) {
    return chartElement(graphicData, base, shapeLabel, context);
  }
  if (uri === TABLE_GRAPHIC_DATA_URI) {
    return tableElement(graphicData, base);
  }
  // SmartArt, OLE objects and the like give no element.
  return null;
}

function graphicDataOf(frame: Element): Element {
  const graphic = firstChildElement(frame, NS.a, 'graphic');
  const graphicData = graphic === null ? null : firstChildElement(graphic, NS.a, 'graphicData');
  if (graphicData === null) {
    throw new DeckReadError('invalid_xml', 'graphic frame has no a:graphic/a:graphicData');
  }
  return graphicData;
}

function chartElement(graphicData: Element, base: ElementBase, shapeLabel: string, context: SlideContext): ElementInput {
  const chartReference = firstChildElement(graphicData, NS.c, 'chart');
  const relationshipId = chartReference?.getAttributeNS(NS.r, 'id') ?? null;
  const chartPartName = relatedPartName(context, relationshipId);
  const chartBytes = chartPartName === null ? undefined : context.pkg.parts.get(chartPartName);
  if (chartPartName === null || chartBytes === undefined) {
    throw new DeckReadError('missing_part', `the chart part is missing (relationship ${relationshipId ?? 'none'})`);
  }

  const contentHash = chartPartContentHash(chartBytes);
  const digest = readChartDigest(parseXmlBytes(chartBytes, chartPartName), shapeLabel);
  return { ...base, kind: 'chart', content_hash: contentHash, native_chart: digest };
}

// One chart may declare up to MAX_CHART_POINTS data points (chart.ts), but a
// deck may hold many charts, so the deck's charts together have the same
// limit. The reference has no such limit: a known difference.
function countChartPoints(digest: NativeChartDigest, chartPoints: { declaredSoFar: number }): void {
  let declared = digest.categories.length;
  for (const series of digest.series) {
    declared += series.values.length;
  }
  chartPoints.declaredSoFar += declared;
  if (chartPoints.declaredSoFar > MAX_CHART_POINTS) {
    throw new DeckReadError('too_large', "the deck's charts together declare more than 1,048,576 data points");
  }
}

// Rows are `a:tr`; cells are every `a:tc`, the continuation cells of a merged
// cell included (they read as ''). Each cell's text is stripped (dp:291).
function tableElement(graphicData: Element, base: ElementBase): ElementInput {
  const table = firstChildElement(graphicData, NS.a, 'tbl');
  if (table === null) {
    throw new DeckReadError('invalid_xml', 'table graphic frame has no a:tbl');
  }
  const rows = childElements(table, NS.a, 'tr').map((row) =>
    childElements(row, NS.a, 'tc').map((cell) => pythonStrip(textFrameText(firstChildElement(cell, NS.a, 'txBody')))),
  );
  // JSON.stringify writes what the reference's
  // `json.dumps(rows, ensure_ascii=False, separators=(",", ":"))` writes.
  return { ...base, kind: 'table', content_hash: sha256Hex(JSON.stringify(rows)), table: rows };
}

// --- pictures --------------------------------------------------------------------

function pictureElement(picture: Element, base: ElementBase, shapeLabel: string, context: SlideContext): ElementInput | null {
  // python-pptx reports a picture in a placeholder as PLACEHOLDER and a video
  // as MEDIA, not PICTURE, so the reference makes no element for either.
  if (placeholderOf(picture) !== null || isVideo(picture)) {
    return null;
  }

  const imageBytes = embeddedImageBytes(picture, shapeLabel, context);
  // A missing part, or bytes that are not a recognised image (EMF, WMF, TIFF),
  // skip the picture; it keeps its shape number all the same (ing:41-61).
  if (imageBytes === null || !isRecognisedImage(imageBytes)) {
    return null;
  }
  const mediaType = sniffMediaType(imageBytes);
  const raster = assetRefFor(imageBytes, mediaType);
  context.assetsToWrite.set(raster.path as string, { bytes: imageBytes, mediaType });
  return { ...base, kind: 'image', content_hash: sha256Hex(imageBytes), raster };
}

function isVideo(picture: Element): boolean {
  const nonVisualProperties = firstChildElement(picture, NS.p, 'nvPicPr');
  const nvPr = nonVisualProperties === null ? null : firstChildElement(nonVisualProperties, NS.p, 'nvPr');
  return nvPr !== null && firstChildElement(nvPr, NS.a, 'videoFile') !== null;
}

// The bytes behind `p:blipFill/a:blip@r:embed`, or null when that part is not
// in the deck. A picture with no `r:embed` at all (a linked `r:link` image) is
// refused: python-pptx raises "no embedded image" (ppx:shapes/picture.py:187-189)
// and the reference only catches AttributeError and KeyError (ing:46-49).
function embeddedImageBytes(picture: Element, shapeLabel: string, context: SlideContext): Uint8Array | null {
  const blipFill = firstChildElement(picture, NS.p, 'blipFill');
  const blip = blipFill === null ? null : firstChildElement(blipFill, NS.a, 'blip');
  if (blip === null || !blip.hasAttributeNS(NS.r, 'embed')) {
    throw new DeckReadError('unembedded_picture', `${shapeLabel}: picture has no embedded image`);
  }
  const relationshipId = blip.getAttributeNS(NS.r, 'embed') ?? '';
  const relationship = context.relationshipsById.get(relationshipId);
  if (relationship?.external === true) {
    // python-pptx raises ValueError for the part behind an external
    // relationship, which the reference does not catch either.
    throw new DeckReadError('unembedded_picture', `${shapeLabel}: picture has no embedded image`);
  }
  const partName = relatedPartName(context, relationshipId);
  return partName === null ? null : (context.pkg.parts.get(partName) ?? null);
}

// --- text shapes -------------------------------------------------------------------

// python-pptx's `Shape.shape_type` (ppx:shapes/autoshape.py:315-325), which
// the reference reads for every shape that is not a chart (dp:267): a
// placeholder, a freeform, an autoshape or a text box. Anything else raises
// NotImplementedError there and fails the deck.
function checkShapeKind(sp: Element): void {
  const ph = placeholderOf(sp);
  if (ph !== null) {
    // python-pptx reads the type to pick the placeholder class.
    placeholderType(ph);
    return;
  }
  const shapeProperties = firstChildElement(sp, NS.p, 'spPr');
  if (shapeProperties === null) {
    // ownEmuBox, which runs first, already refuses this; checked again so
    // this function does not depend on that order.
    throw new DeckReadError('invalid_xml', 'p:sp has no spPr');
  }
  const hasCustomGeometry = firstChildElement(shapeProperties, NS.a, 'custGeom') !== null;
  const hasPresetGeometry = firstChildElement(shapeProperties, NS.a, 'prstGeom') !== null;
  if (hasCustomGeometry || hasPresetGeometry || isTextBox(sp)) {
    return;
  }
  throw new DeckReadError('unsupported_content', 'shape has no geometry and is not a text box, so its kind is unknown');
}

// `p:nvSpPr/p:cNvSpPr@txBox`, an xsd:boolean that defaults to false.
function isTextBox(sp: Element): boolean {
  const nonVisualProperties = firstChildElement(sp, NS.p, 'nvSpPr');
  const shapeLocks = nonVisualProperties === null ? null : firstChildElement(nonVisualProperties, NS.p, 'cNvSpPr');
  if (shapeLocks === null) {
    throw new DeckReadError('invalid_xml', 'p:sp has no nvSpPr/cNvSpPr');
  }
  const rawTextBox = shapeLocks.getAttribute('txBox');
  if (rawTextBox === null || rawTextBox === '0' || rawTextBox === 'false') {
    return false;
  }
  if (rawTextBox === '1' || rawTextBox === 'true') {
    return true;
  }
  throw new DeckReadError('invalid_xml', `txBox="${rawTextBox}" is not a boolean`);
}

// A text element needs text that is not only whitespace (dp:301-302); its
// hash is of the text as written, whitespace included.
function textElement(sp: Element, base: ElementBase): ElementInput | null {
  const text = shapeText(sp);
  if (pythonStrip(text) === '') {
    return null;
  }
  return { ...base, kind: 'text', content_hash: sha256Hex(text), text };
}

// --- helpers -------------------------------------------------------------------------

function relatedPartName(context: SlideContext, relationshipId: string | null): string | null {
  if (relationshipId === null) {
    return null;
  }
  return context.relationshipsById.get(relationshipId)?.target ?? null;
}

// Runs `read` and puts the shape label in front of the message of any
// DeckReadError it throws, keeping the code and the original error as cause.
function withShapeLabel<T>(shapeLabel: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof DeckReadError && !error.message.startsWith(shapeLabel)) {
      throw new DeckReadError(error.code, `${shapeLabel}: ${error.message}`, { cause: error });
    }
    throw error;
  }
}
