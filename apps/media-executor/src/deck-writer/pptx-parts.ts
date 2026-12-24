// The XML parts of the .pptx: one theme, one master, one layout, and one part per slide made
// only of text boxes and rectangles. The brand lives in the theme and the master: shapes name
// theme colours, and the logo is drawn by the master, so it is on every slide without being a
// shape of any slide (the deck reader would otherwise list it once per slide).
import type { Brand, BrandColors, Logo } from './brand.ts';
import { fontFamilyOf, LOGO_BOX, SLIDE_HEIGHT_PT, SLIDE_WIDTH_PT } from './layout.ts';
import type { Box, RectangleShape, ShapeColor, SlideShape, TextShape } from './layout.ts';
import type { ZipEntry } from './zip-writer.ts';

// EMU (English Metric Units) are the file's unit of length.
const EMU_PER_POINT = 12_700;
const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NAMESPACES =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const OFFICE_RELATIONSHIPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_RELATIONSHIPS = 'http://schemas.openxmlformats.org/package/2006/relationships';
// The namespace of docProps/core.xml. The relationship that points at that part has a type
// with nearly the same name, which is not a namespace.
const CORE_PROPERTIES_NAMESPACE = 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties';
const PRESENTATION_TYPES = 'application/vnd.openxmlformats-officedocument.presentationml';
// The fixed creation time that keeps two runs byte-identical (the zip's own fixed date).
const FIXED_TIMESTAMP = '1980-01-01T00:00:00Z';

const THEME_COLOR: Record<ShapeColor, string> = { text: 'tx1', accent: 'accent1', muted: 'accent2', tint: 'accent3' };

export interface DeckDocument {
  title: string;
  subtitle: string | undefined;
  slides: SlideShape[][];
  brand: Brand;
}

// Shape ids are unique in the whole deck, not only on their slide: the first shape of slide 3
// is 301. `decompose` reports them as `source_ref.shape_id`, the key to a shape's facts.
export function shapeIdOf(slideNumber: number, shapeIndex: number): number {
  return slideNumber * 100 + shapeIndex + 1;
}

// Every part, in the one order they are written in.
export function pptxParts(deck: DeckDocument): ZipEntry[] {
  const { brand, slides } = deck;
  const slideNumbers = slides.map((_, index) => index + 1);
  const parts: ZipEntry[] = [
    { name: '[Content_Types].xml', data: contentTypes(slideNumbers) },
    { name: '_rels/.rels', data: packageRelationships() },
    { name: 'docProps/core.xml', data: coreProperties(deck.title, deck.subtitle) },
    { name: 'ppt/presentation.xml', data: presentation(slideNumbers) },
    { name: 'ppt/_rels/presentation.xml.rels', data: presentationRelationships(slideNumbers) },
    { name: 'ppt/theme/theme1.xml', data: theme(brand) },
    { name: 'ppt/slideMasters/slideMaster1.xml', data: slideMaster(brand.logo) },
    { name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels', data: masterRelationships(brand.logo !== null) },
    { name: 'ppt/slideLayouts/slideLayout1.xml', data: slideLayout() },
    { name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels', data: relationships([['slideMaster', '../slideMasters/slideMaster1.xml']]) },
  ];
  for (const [index, shapes] of slides.entries()) {
    const slideNumber = index + 1;
    parts.push({ name: `ppt/slides/slide${slideNumber}.xml`, data: slidePart(shapes, slideNumber, brand) });
    parts.push({ name: `ppt/slides/_rels/slide${slideNumber}.xml.rels`, data: relationships([['slideLayout', '../slideLayouts/slideLayout1.xml']]) });
  }
  if (brand.logo !== null) {
    parts.push({ name: 'ppt/media/logo.png', data: brand.logo.png });
  }
  return parts;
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

// --- master, layout and theme -------------------------------------------------------------

function slideMaster(logo: Logo | null): string {
  const background = '<p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>';
  const logoXml = logo === null ? '' : logoPicture(logo);
  return (
    `${XML_DECLARATION}<p:sldMaster ${NAMESPACES}><p:cSld>${background}<p:spTree>${SHAPE_TREE_START}${logoXml}</p:spTree></p:cSld>` +
    '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" ' +
    'accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
    '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>' +
    '<p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>'
  );
}

// The logo keeps its proportions, as large as its corner allows, against the corner's top right.
function logoPicture(logo: Logo): string {
  const scale = Math.min(LOGO_BOX.width / logo.widthPx, LOGO_BOX.height / logo.heightPx);
  const width = logo.widthPx * scale;
  const height = logo.heightPx * scale;
  const box: Box = { x: LOGO_BOX.x + LOGO_BOX.width - width, y: LOGO_BOX.y, width, height };
  return (
    '<p:pic><p:nvPicPr><p:cNvPr id="2" name="logo"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>' +
    '<p:blipFill><a:blip r:embed="rId3"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>' +
    `<p:spPr>${transform(box)}${RECTANGLE_GEOMETRY}</p:spPr></p:pic>`
  );
}

function slideLayout(): string {
  return (
    `${XML_DECLARATION}<p:sldLayout ${NAMESPACES} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${SHAPE_TREE_START}</p:spTree></p:cSld>` +
    '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>'
  );
}

function theme(brand: Brand): string {
  const name = escapeXml(brand.name);
  const family = escapeXml(brand.fontFamily);
  const fonts = `<a:latin typeface="${family}"/><a:ea typeface=""/><a:cs typeface=""/>`;
  // Three of each fill, line and effect style are required, though no shape here uses them.
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const line = `<a:ln w="9525" cap="flat" cmpd="sng" algn="ctr">${fill}<a:prstDash val="solid"/></a:ln>`;
  const effect = '<a:effectStyle><a:effectLst/></a:effectStyle>';
  return (
    `${XML_DECLARATION}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="${name}"><a:themeElements>` +
    `<a:clrScheme name="${name}">${themeColors(brand.colors)}</a:clrScheme>` +
    `<a:fontScheme name="${name}"><a:majorFont>${fonts}</a:majorFont><a:minorFont>${fonts}</a:minorFont></a:fontScheme>` +
    `<a:fmtScheme name="${name}"><a:fillStyleLst>${fill.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${line.repeat(3)}</a:lnStyleLst>` +
    `<a:effectStyleLst>${effect.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${fill.repeat(3)}</a:bgFillStyleLst></a:fmtScheme>` +
    '</a:themeElements></a:theme>'
  );
}

// The twelve theme colours, in the order the format requires. The unused ones repeat the
// brand's four, so a colour picked by hand in PowerPoint is still a brand colour.
function themeColors(colors: BrandColors): string {
  const { background, text, accent, muted } = colors;
  const tint = mixColors(background, muted, 0.14);
  const slots: [string, string][] = [
    ['dk1', text], ['lt1', background], ['dk2', text], ['lt2', background],
    ['accent1', accent], ['accent2', muted], ['accent3', tint], ['accent4', accent], ['accent5', muted], ['accent6', tint],
    ['hlink', accent], ['folHlink', muted],
  ];
  return slots.map(([slot, color]) => `<a:${slot}><a:srgbClr val="${color.slice(1).toUpperCase()}"/></a:${slot}>`).join('');
}

// `share` of `added` mixed into `base`, both #RRGGBB.
function mixColors(base: string, added: string, share: number): string {
  const channels = [1, 3, 5].map((start) => {
    const baseChannel = Number.parseInt(base.slice(start, start + 2), 16);
    const addedChannel = Number.parseInt(added.slice(start, start + 2), 16);
    const mixed = Math.round(baseChannel * (1 - share) + addedChannel * share);
    return mixed.toString(16).padStart(2, '0');
  });
  return `#${channels.join('')}`;
}

// --- the package -----------------------------------------------------------------------------

// Relationship ids are rId1, rId2 and so on, in the order given.
function relationships(targets: [type: string, target: string][]): string {
  const items = targets.map(([type, target], index) => `<Relationship Id="rId${index + 1}" Type="${OFFICE_RELATIONSHIPS}/${type}" Target="${target}"/>`);
  return `${XML_DECLARATION}<Relationships xmlns="${PACKAGE_RELATIONSHIPS}">${items.join('')}</Relationships>`;
}

function masterRelationships(hasLogo: boolean): string {
  const targets: [string, string][] = [['slideLayout', '../slideLayouts/slideLayout1.xml'], ['theme', '../theme/theme1.xml']];
  return relationships(hasLogo ? [...targets, ['image', '../media/logo.png']] : targets);
}

// The slides come first, so slide N is rIdN.
function presentationRelationships(slideNumbers: number[]): string {
  const slideTargets = slideNumbers.map((number): [string, string] => ['slide', `slides/slide${number}.xml`]);
  return relationships([...slideTargets, ['slideMaster', 'slideMasters/slideMaster1.xml'], ['theme', 'theme/theme1.xml']]);
}

function presentation(slideNumbers: number[]): string {
  const masterRelationshipId = `rId${slideNumbers.length + 1}`;
  // Slide ids start at 256 by the format's rule.
  const slideIds = slideNumbers.map((number) => `<p:sldId id="${255 + number}" r:id="rId${number}"/>`).join('');
  return (
    `${XML_DECLARATION}<p:presentation ${NAMESPACES}>` +
    `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="${masterRelationshipId}"/></p:sldMasterIdLst>` +
    `<p:sldIdLst>${slideIds}</p:sldIdLst>` +
    `<p:sldSz cx="${emu(SLIDE_WIDTH_PT)}" cy="${emu(SLIDE_HEIGHT_PT)}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`
  );
}

function packageRelationships(): string {
  return (
    `${XML_DECLARATION}<Relationships xmlns="${PACKAGE_RELATIONSHIPS}">` +
    `<Relationship Id="rId1" Type="${OFFICE_RELATIONSHIPS}/officeDocument" Target="ppt/presentation.xml"/>` +
    `<Relationship Id="rId2" Type="${PACKAGE_RELATIONSHIPS}/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`
  );
}

function coreProperties(title: string, subtitle: string | undefined): string {
  const subject = subtitle === undefined ? '' : `<dc:subject>${escapeXml(subtitle)}</dc:subject>`;
  const timestamp = (name: string) => `<dcterms:${name} xsi:type="dcterms:W3CDTF">${FIXED_TIMESTAMP}</dcterms:${name}>`;
  return (
    `${XML_DECLARATION}<cp:coreProperties xmlns:cp="${CORE_PROPERTIES_NAMESPACE}" ` +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    `<dc:title>${escapeXml(title)}</dc:title>${subject}<dc:creator>briefrender</dc:creator>${timestamp('created')}${timestamp('modified')}</cp:coreProperties>`
  );
}

function contentTypes(slideNumbers: number[]): string {
  const overrides: [string, string][] = [
    ['/docProps/core.xml', 'application/vnd.openxmlformats-package.core-properties+xml'],
    ['/ppt/presentation.xml', `${PRESENTATION_TYPES}.presentation.main+xml`],
    ['/ppt/theme/theme1.xml', 'application/vnd.openxmlformats-officedocument.theme+xml'],
    ['/ppt/slideMasters/slideMaster1.xml', `${PRESENTATION_TYPES}.slideMaster+xml`],
    ['/ppt/slideLayouts/slideLayout1.xml', `${PRESENTATION_TYPES}.slideLayout+xml`],
    ...slideNumbers.map((number): [string, string] => [`/ppt/slides/slide${number}.xml`, `${PRESENTATION_TYPES}.slide+xml`]),
  ];
  const overrideXml = overrides.map(([part, type]) => `<Override PartName="${part}" ContentType="${type}"/>`).join('');
  return (
    `${XML_DECLARATION}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    `<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>${overrideXml}</Types>`
  );
}
