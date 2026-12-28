// Where a brief's texts, chart and code go on a slide, and how each kind of text looks. Units
// are points (1/72 inch); the slide is 960 x 540, so one point is two pixels in a 1920 x 1080
// video. Sizes are fixed: text is never shrunk to fit.
//
// The places are written into deck.json, where they can be changed; the looks are not, they
// follow from an element's role. draw-unit.ts turns both into drawing instructions.
//
// Nothing here reaches below 80 % of the slide's height: the video draws captions there.
import { isPlainRelativePath } from '../../../contracts/src/brief.ts';
import type { BriefPoint, BriefSlide, CodeBesidePicture, Fact } from '../../../contracts/src/brief.ts';
import type { DrawnChart } from '../../../contracts/src/drawn-deck.ts';
import type { TextRoom } from './document-text.ts';
import { breakLines, CODE_FONT_FAMILY, findFace, supportedFamilies, undrawableCharacters } from './text-fit.ts';
import type { FontFace, FontStyle } from './text-fit.ts';

export const SLIDE_WIDTH_PT = 960;
export const SLIDE_HEIGHT_PT = 540;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

// --- looks ---------------------------------------------------------------------------

export interface TextStyle {
  font: 'brand' | 'code';
  weight: FontStyle;
  sizePt: number;
  color: 'text' | 'accent' | 'muted';
  align: 'left' | 'center';
}

const BOLD: Pick<TextStyle, 'font' | 'weight' | 'align'> = { font: 'brand', weight: 'bold', align: 'left' };
const REGULAR: Pick<TextStyle, 'font' | 'weight' | 'align'> = { font: 'brand', weight: 'regular', align: 'left' };

// 'title' is the large heading of a title slide, or of a closing slide with nothing else on it.
export const TEXT_STYLES = {
  kicker: { ...BOLD, sizePt: 16, color: 'accent' },
  title: { ...BOLD, sizePt: 52, color: 'text' },
  heading: { ...BOLD, sizePt: 36, color: 'text' },
  subtitle: { ...REGULAR, sizePt: 24, color: 'muted' },
  point: { ...REGULAR, sizePt: 28, color: 'text' },
  // Running text of a document, such as a notebook's. A brief has none.
  body: { ...REGULAR, sizePt: 20, color: 'text' },
} as const satisfies Record<string, TextStyle>;

export type TextRole = keyof typeof TEXT_STYLES;

export const CODE_STYLE: TextStyle = { font: 'code', weight: 'regular', sizePt: 16, color: 'text', align: 'left' };
// Code that shares the slide with a picture: about 56 columns fit in its box.
export const SIDE_CODE_STYLE: TextStyle = { ...CODE_STYLE, sizePt: 13 };
// The small label above a chart (its unit) or a code block (its language).
export const LABEL_STYLE: TextStyle = { ...REGULAR, sizePt: 16, color: 'muted' };
export const CHART_VALUE_STYLE: TextStyle = { ...BOLD, sizePt: 24, color: 'text', align: 'center' };
export const CHART_CATEGORY_STYLE: TextStyle = { ...REGULAR, sizePt: 16, color: 'muted', align: 'center' };

export function faceOf(style: TextStyle, fontFamily: string): FontFace {
  return findFace(style.font === 'code' ? CODE_FONT_FAMILY : fontFamily, style.weight);
}

// --- places --------------------------------------------------------------------------

const MARGIN = 48;
const CONTENT_WIDTH = SLIDE_WIDTH_PT - 2 * MARGIN;
// The logo's corner is kept free on every slide, with or without a logo, so adding a logo
// to a brand never makes a brief that fitted stop fitting.
export const LOGO_BOX: Box = { x: SLIDE_WIDTH_PT - MARGIN - 112, y: 28, width: 112, height: 48 };

// The logo keeps its proportions, as large as its corner allows, against the corner's top right.
export function logoBox(widthPx: number, heightPx: number): Box {
  const scale = Math.min(LOGO_BOX.width / widthPx, LOGO_BOX.height / heightPx);
  const width = widthPx * scale;
  return { x: LOGO_BOX.x + LOGO_BOX.width - width, y: LOGO_BOX.y, width, height: heightPx * scale };
}

const HEADING_WIDTH = LOGO_BOX.x - MARGIN - 24;
// Just below the heading's box. It cannot move down: a code panel needs the height for 12 lines.
const CONTENT_TOP = 162;
// 80 % of the height. A caption of two lines starts at 80.3 % (433.8 points) when the whole
// slide is shown; layout.test.ts checks this against the renderer's own caption layout.
export const CONTENT_BOTTOM = 432;

const KICKER_BOX: Box = { x: MARGIN, y: 36, width: HEADING_WIDTH, height: 24 };
const HEADING_MAX_LINES = 2;
const HEADING_BOX: Box = { x: MARGIN, y: 62, width: HEADING_WIDTH, height: 90 };
// A chart or a code block, with the label above it.
const FIGURE_BOX: Box = { x: MARGIN, y: CONTENT_TOP, width: CONTENT_WIDTH, height: CONTENT_BOTTOM - CONTENT_TOP };

// A picture of the app on the left, the code on the right. The code is wider: a line of code
// cannot be broken, and a picture can be made smaller.
const PICTURE_WIDTH = 372;
const SIDE_GAP = 20;
const PICTURE_BOX: Box = { ...FIGURE_BOX, width: PICTURE_WIDTH };
const SIDE_CODE_BOX: Box = { ...FIGURE_BOX, x: MARGIN + PICTURE_WIDTH + SIDE_GAP, width: CONTENT_WIDTH - PICTURE_WIDTH - SIDE_GAP };

export type PlacedElement =
  | { role: TextRole; box: Box; text: string; factIds: string[] }
  | { role: 'chart'; box: Box; chart: DrawnChart; factIds: string[] }
  | { role: 'code'; box: Box; text: string; language: string | undefined; factIds: string[] }
  // `briefPath`: the picture's path as the brief gives it.
  | { role: 'picture'; box: Box; briefPath: string; text: string; factIds: string[] }
  | { role: 'side_code'; box: Box; text: string; label: string; factIds: string[] };

// One slide of a brief, in reading order. The brief's subtitle is passed in for the slide that
// shows it. Whether the texts fit their boxes is checked when the slide is drawn.
export function layOutSlide(slide: BriefSlide, subtitle: string | undefined, fontFamily: string, facts: Fact[]): PlacedElement[] {
  switch (slide.kind) {
    case 'title':
      return titleElements(slide.heading, slide.kicker, subtitle, fontFamily);
    case 'closing':
      if (slide.points === undefined) {
        return titleElements(slide.heading, undefined, undefined, fontFamily);
      }
      return [...headingElements(slide.heading, undefined), ...pointElements(slide.points)];
    case 'points':
      return [...headingElements(slide.heading, slide.kicker), ...pointElements(slide.points)];
    case 'chart': {
      const { categories, values, unit, fact_ids } = slide.chart;
      const chart: DrawnChart = { unit: unit ?? null, categories, values };
      return [...headingElements(slide.heading, slide.kicker), { role: 'chart', box: FIGURE_BOX, chart, factIds: fact_ids }];
    }
    case 'code': {
      const { text, language, fact_ids } = slide.code;
      return [...headingElements(slide.heading, slide.kicker), { role: 'code', box: FIGURE_BOX, text, language, factIds: fact_ids }];
    }
    case 'code_beside_picture':
      return [...headingElements(slide.heading, slide.kicker), ...besidePictureElements(slide, facts, fontFamily)];
  }
}

function besidePictureElements({ picture, code }: CodeBesidePicture, facts: Fact[], fontFamily: string): PlacedElement[] {
  return [
    { role: 'picture', box: PICTURE_BOX, briefPath: picture.path, text: picture.shows, factIds: picture.fact_ids },
    { role: 'side_code', box: SIDE_CODE_BOX, text: code.text, label: fileLabel(code.fact_ids, facts, fontFamily), factIds: code.fact_ids },
  ];
}

// 'checkout.ts, lines 10 to 21', from the first `file` fact that the code cites.
function fileLabel(factIds: string[], facts: Fact[], fontFamily: string): string {
  const sources = factIds.map((id) => facts.find((fact) => fact.id === id)?.source);
  const file = sources.find((source) => source?.kind === 'file' && isPlainRelativePath(source.path));
  if (file?.kind !== 'file') {
    throw new Error('the code cites no file'); // the brief's own check refuses this first
  }
  const [first, last] = file.lines ?? [null, null];
  const lines = first === null ? '' : first === last ? `, line ${first}` : `, lines ${first} to ${last}`;
  const face = faceOf(LABEL_STYLE, fontFamily);
  // The user cannot change a file's name for a video, so a sign that the font lacks becomes '?'
  // and a long name loses its start. Its end says what kind of file it is.
  const name = [...(file.path.split('/').at(-1) ?? '')].map((sign) => (undrawableCharacters(sign, face).length > 0 ? '?' : sign));
  const labels = name.map((_, cut) => `${cut === 0 ? '' : '...'}${name.slice(cut).join('')}${lines}`);
  const measure = { face, sizePt: LABEL_STYLE.sizePt, widthPt: SIDE_CODE_BOX.width };
  return labels.find((label) => breakLines(label, measure)?.length === 1) ?? `...${lines}`;
}

function headingElements(heading: string, kicker: string | undefined): PlacedElement[] {
  const headingElement: PlacedElement = { role: 'heading', box: HEADING_BOX, text: heading, factIds: [] };
  if (kicker === undefined) {
    return [headingElement];
  }
  return [{ role: 'kicker', box: KICKER_BOX, text: kicker, factIds: [] }, headingElement];
}

// Not a brief's: a heading with running text below it, for a document.
export function layOutText(heading: string, text: string): PlacedElement[] {
  return [...headingElements(heading, undefined), { role: 'body', box: FIGURE_BOX, text, factIds: [] }];
}

const TITLE_TOP = 142;
const TITLE_MAX_LINES = 3;

// How much text fits, for a text that has to be cut or spread before it is laid out.
export function roomFor(role: 'title' | 'heading' | 'body', fontFamily: string): TextRoom {
  const style = TEXT_STYLES[role];
  const face = faceOf(style, fontFamily);
  const lineHeight = face.lineHeightEm * style.sizePt;
  const box = role === 'heading' ? HEADING_BOX : FIGURE_BOX;
  const maxLines = role === 'title' ? TITLE_MAX_LINES : Math.floor(box.height / lineHeight);
  return { measure: { face, sizePt: style.sizePt, widthPt: box.width }, maxLines };
}

// The title's box is as tall as its lines, so the subtitle follows it closely.
function titleElements(title: string, kicker: string | undefined, subtitle: string | undefined, fontFamily: string): PlacedElement[] {
  const elements: PlacedElement[] = [];
  if (kicker !== undefined) {
    elements.push({ role: 'kicker', box: { x: MARGIN, y: 110, width: CONTENT_WIDTH, height: 24 }, text: kicker, factIds: [] });
  }
  const height = titleHeight(title, fontFamily);
  elements.push({ role: 'title', box: { x: MARGIN, y: TITLE_TOP, width: CONTENT_WIDTH, height }, text: title, factIds: [] });
  if (subtitle !== undefined) {
    const box: Box = { x: MARGIN, y: TITLE_TOP + height + 16, width: CONTENT_WIDTH, height: 60 };
    elements.push({ role: 'subtitle', box, text: subtitle, factIds: [] });
  }
  return elements;
}

// A title of more lines than allowed gets a box for the allowed ones, so drawing it is refused.
function titleHeight(title: string, fontFamily: string): number {
  const { sizePt } = TEXT_STYLES.title;
  const face = faceOf(TEXT_STYLES.title, fontFamily);
  const lineCount = breakLines(title, { face, sizePt, widthPt: CONTENT_WIDTH })?.length ?? 1;
  return Math.ceil(Math.min(lineCount, TITLE_MAX_LINES) * face.lineHeightEm * sizePt);
}

// For code that writes a brief: whether a text can be drawn as a point, as the heading of a
// title slide or as the heading of another slide, in every font a brand may name.
export function fitsAsPoint(text: string): boolean {
  return fitsInEveryFont(text, TEXT_STYLES.point, CONTENT_WIDTH - POINT_INDENT, POINT_MAX_LINES);
}

export function fitsAsTitle(text: string): boolean {
  return fitsInEveryFont(text, TEXT_STYLES.title, CONTENT_WIDTH, TITLE_MAX_LINES);
}

export function fitsAsHeading(text: string): boolean {
  return fitsInEveryFont(text, TEXT_STYLES.heading, HEADING_WIDTH, HEADING_MAX_LINES);
}

function fitsInEveryFont(text: string, style: TextStyle, widthPt: number, maxLines: number): boolean {
  return supportedFamilies().every((family) => {
    const lines = breakLines(text, { face: faceOf(style, family), sizePt: style.sizePt, widthPt });
    return lines !== null && lines.length <= maxLines;
  });
}

// The characters no point can hold, because some font a brand may name does not draw them.
export function undrawableInAPoint(text: string): string[] {
  const missing = supportedFamilies().flatMap((family) => undrawableCharacters(text, faceOf(TEXT_STYLES.point, family)));
  return [...new Set(missing)];
}

const POINT_PITCH = 94;
const POINT_MAX_LINES = 2;
const POINT_HEIGHT = 70;
// Room for the coloured mark that is drawn beside a point.
export const POINT_INDENT = 28;

function pointElements(points: BriefPoint[]): PlacedElement[] {
  return points.map((point, index) => {
    const box: Box = { x: MARGIN + POINT_INDENT, y: CONTENT_TOP + index * POINT_PITCH, width: CONTENT_WIDTH - POINT_INDENT, height: POINT_HEIGHT };
    return { role: 'point', box, text: point.text, factIds: point.fact_ids };
  });
}
