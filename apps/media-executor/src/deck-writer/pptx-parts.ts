// The XML parts of the .pptx: one theme, one master, one layout, and one part per slide made
// only of text boxes and rectangles. The brand lives in the theme and the master: shapes name
// theme colours, and the logo is drawn by the master, so it is on every slide without being a
// shape of any slide (the deck reader would otherwise list it once per slide).
import type { Brand, BrandColors, Logo } from './brand.ts';
import { fontFamilyOf, LOGO_BOX, SLIDE_HEIGHT_PT, SLIDE_WIDTH_PT } from './layout.ts';
import type { Box, RectangleShape, ShapeColor, SlideShape, TextShape } from './layout.ts';

// EMU (English Metric Units) are the file's unit of length.
const EMU_PER_POINT = 12_700;
const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NAMESPACES =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

const THEME_COLOR: Record<ShapeColor, string> = { text: 'tx1', accent: 'accent1', muted: 'accent2', tint: 'accent3' };

// Shape ids are unique in the whole deck, not only on their slide: the first shape of slide 3
// is 301. `decompose` reports them as `source_ref.shape_id`, the key to a shape's facts.
export function shapeIdOf(slideNumber: number, shapeIndex: number): number {
  return slideNumber * 100 + shapeIndex + 1;
}

// For element text and for attributes in double quotes. Characters that XML forbids were
// refused when the brief and the brand were read.
function escapeXml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

// --- shapes ----------------------------------------------------------------------------

function emu(points: number): number {
  return Math.round(points * EMU_PER_POINT);
}

function transform(box: Box): string {
  return `<a:xfrm><a:off x="${emu(box.x)}" y="${emu(box.y)}"/><a:ext cx="${emu(box.width)}" cy="${emu(box.height)}"/></a:xfrm>`;
}

function solidFill(color: ShapeColor): string {
  return `<a:solidFill><a:schemeClr val="${THEME_COLOR[color]}"/></a:solidFill>`;
}

const RECTANGLE_GEOMETRY = '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';

function shapeXml(shape: SlideShape, shapeId: number, brand: Brand): string {
  return shape.kind === 'text' ? textBoxXml(shape, shapeId, brand) : rectangleXml(shape, shapeId);
}

function rectangleXml(shape: RectangleShape, shapeId: number): string {
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${shapeId}" name="${escapeXml(shape.name)}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr>${transform(shape.box)}${RECTANGLE_GEOMETRY}${solidFill(shape.color)}<a:ln><a:noFill/></a:ln></p:spPr></p:sp>`
  );
}

// No insets and no autofit: the box is exactly the area the layout measured the text for.
const TEXT_BODY = '<a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="t"><a:noAutofit/></a:bodyPr><a:lstStyle/>';

function textBoxXml(shape: TextShape, shapeId: number, brand: Brand): string {
  const { style } = shape;
  const family = escapeXml(fontFamilyOf(style, brand));
  // All three script slots name the same font, so a sign such as an arrow, which an
  // application may count as East Asian text, is not drawn with some other font.
  const fonts = `<a:latin typeface="${family}"/><a:ea typeface="${family}"/><a:cs typeface="${family}"/>`;
  const properties = `lang="en-US" sz="${style.sizePt * 100}" b="${style.weight === 'bold' ? 1 : 0}"`;
  const appearance = solidFill(style.color) + fonts;
  const paragraphStart = `<a:p><a:pPr algn="${style.align === 'center' ? 'ctr' : 'l'}"/>`;

  // Only code has line breaks: each of its lines is a paragraph, which the reader joins again.
  const paragraphs = shape.text.split('\n').map((line) => {
    const run = line === '' ? '' : `<a:r><a:rPr ${properties}>${appearance}</a:rPr><a:t>${escapeXml(line)}</a:t></a:r>`;
    return `${paragraphStart}${run}<a:endParaRPr ${properties}>${appearance}</a:endParaRPr></a:p>`;
  });
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${shapeId}" name="${escapeXml(shape.name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr>${transform(shape.box)}${RECTANGLE_GEOMETRY}<a:noFill/></p:spPr>` +
    `<p:txBody>${TEXT_BODY}${paragraphs.join('')}</p:txBody></p:sp>`
  );
}

// Every shape tree starts with this empty group description; its id 1 belongs to the tree.
const SHAPE_TREE_START =
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
  '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

function slidePart(shapes: SlideShape[], slideNumber: number, brand: Brand): string {
  const shapesXml = shapes.map((shape, index) => shapeXml(shape, shapeIdOf(slideNumber, index), brand)).join('');
  return (
    `${XML_DECLARATION}<p:sld ${NAMESPACES}><p:cSld><p:spTree>${SHAPE_TREE_START}${shapesXml}</p:spTree></p:cSld>` +
    '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>'
  );
}
