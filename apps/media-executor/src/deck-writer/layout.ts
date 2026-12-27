// Decides where everything on a slide goes and at what size, and refuses text that would not
// fit. Units are points (1/72 inch); the slide is 960 x 540, so one point is two pixels in a
// 1920 x 1080 picture. Sizes are fixed: text is never shrunk to fit.
//
// Nothing reaches below 80 % of the slide's height: the video draws captions there.
import type { Brief, BriefChart, BriefPoint, BriefSlide } from '../../../../packages/contracts/src/brief.ts';
import { describeCharacter } from '../../../../packages/contracts/src/printable-text.ts';
import type { Brand } from './brand.ts';
import type { DeckIssue } from './deck-issues.ts';
import { CODE_FONT_FAMILY, countLines, findFace, undrawableCharacters } from '../../../../packages/render/src/slide/text-fit.ts';
import type { FontStyle } from '../../../../packages/render/src/slide/text-fit.ts';

export const SLIDE_WIDTH_PT = 960;
export const SLIDE_HEIGHT_PT = 540;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ShapeColor = 'text' | 'accent' | 'muted' | 'tint';

export type TextRole =
  | 'kicker'
  | 'heading'
  | 'subtitle'
  | 'point'
  | 'chart_unit'
  | 'chart_value'
  | 'chart_category'
  | 'code_language'
  | 'code';

export interface TextStyle {
  font: 'brand' | 'code';
  weight: FontStyle;
  sizePt: number;
  color: ShapeColor;
  align: 'left' | 'center';
}

export interface TextShape {
  kind: 'text';
  role: TextRole;
  // For people: 'point 1'. It names the shape in PowerPoint and in refusals.
  name: string;
  box: Box;
  text: string;
  style: TextStyle;
  factIds: string[];
}

export interface RectangleShape {
  kind: 'rectangle';
  name: string;
  box: Box;
  color: ShapeColor;
}

export type SlideShape = TextShape | RectangleShape;

export type LayoutResult = { status: 'laid_out'; slides: SlideShape[][] } | { status: 'refused'; issues: DeckIssue[] };

// --- the grid ------------------------------------------------------------------------

const MARGIN = 48;
const CONTENT_WIDTH = SLIDE_WIDTH_PT - 2 * MARGIN;
// The logo's corner is kept free on every slide, with or without a logo, so adding a logo
// to a brand never makes a brief that fitted stop fitting.
export const LOGO_BOX: Box = { x: SLIDE_WIDTH_PT - MARGIN - 112, y: 28, width: 112, height: 48 };
const HEADING_WIDTH = LOGO_BOX.x - MARGIN - 24;
// Just below the heading's box. It cannot move down: a code panel needs the height for 12 lines.
const CONTENT_TOP = 162;
// 80 % of the height. A caption of two lines starts at 80.3 % (433.8 points) when the whole
// slide is shown; layout.test.ts checks this against the renderer's own caption layout.
export const CONTENT_BOTTOM = 432;

const KICKER_BOX: Box = { x: MARGIN, y: 36, width: HEADING_WIDTH, height: 24 };
const HEADING_BOX: Box = { x: MARGIN, y: 62, width: HEADING_WIDTH, height: 90 };
// The small label above a chart (its unit) or a code block (its language).
const LABEL_BOX: Box = { x: MARGIN, y: CONTENT_TOP, width: CONTENT_WIDTH, height: 22 };

const LEFT: Pick<TextStyle, 'font' | 'align'> = { font: 'brand', align: 'left' };
const CENTERED: Pick<TextStyle, 'font' | 'align'> = { font: 'brand', align: 'center' };
const KICKER_STYLE: TextStyle = { ...LEFT, weight: 'bold', sizePt: 16, color: 'accent' };
const HEADING_STYLE: TextStyle = { ...LEFT, weight: 'bold', sizePt: 36, color: 'text' };
const BIG_HEADING_STYLE: TextStyle = { ...LEFT, weight: 'bold', sizePt: 52, color: 'text' };
const SUBTITLE_STYLE: TextStyle = { ...LEFT, weight: 'regular', sizePt: 24, color: 'muted' };
const POINT_STYLE: TextStyle = { ...LEFT, weight: 'regular', sizePt: 28, color: 'text' };
const LABEL_STYLE: TextStyle = { ...LEFT, weight: 'regular', sizePt: 16, color: 'muted' };
const VALUE_STYLE: TextStyle = { ...CENTERED, weight: 'bold', sizePt: 24, color: 'text' };
const CATEGORY_STYLE: TextStyle = { ...CENTERED, weight: 'regular', sizePt: 16, color: 'muted' };
const CODE_STYLE: TextStyle = { font: 'code', weight: 'regular', sizePt: 16, color: 'text', align: 'left' };

// --- the brief ------------------------------------------------------------------------

export function layOutBrief(brief: Brief, brand: Brand): LayoutResult {
  const issues: DeckIssue[] = [];
  // The brief's subtitle belongs under its title, so it goes on the first title slide.
  const subtitleSlideIndex = brief.slides.findIndex((slide) => slide.kind === 'title');
  const slides = brief.slides.map((slide, index) => {
    const subtitle = index === subtitleSlideIndex ? brief.subtitle : undefined;
    const shapes = slideShapes(slide, subtitle, brand);
    for (const shape of shapes) {
      if (shape.kind === 'text') {
        issues.push(...fitIssues(shape, `Slide ${index + 1}, ${shape.name}`, brand));
      }
    }
    return shapes;
  });
  return issues.length > 0 ? { status: 'refused', issues } : { status: 'laid_out', slides };
}

function slideShapes(slide: BriefSlide, subtitle: string | undefined, brand: Brand): SlideShape[] {
  switch (slide.kind) {
    case 'title':
      return bigHeadingShapes(slide.heading, slide.kicker, subtitle, brand);
    case 'closing':
      if (slide.points === undefined) {
        return bigHeadingShapes(slide.heading, undefined, undefined, brand);
      }
      return [...headingShapes(slide.heading, undefined), ...pointShapes(slide.points, brand)];
    case 'points':
      return [...headingShapes(slide.heading, slide.kicker), ...pointShapes(slide.points, brand)];
    case 'chart':
      return [...headingShapes(slide.heading, slide.kicker), ...chartShapes(slide.chart)];
    case 'code':
      return [...headingShapes(slide.heading, slide.kicker), ...codeShapes(slide.code)];
  }
}

function textShape(role: TextRole, name: string, text: string, box: Box, style: TextStyle, factIds: string[] = []): TextShape {
  return { kind: 'text', role, name, box, text, style, factIds };
}

function headingShapes(heading: string, kicker: string | undefined): SlideShape[] {
  const headingShape = textShape('heading', 'heading', heading, HEADING_BOX, HEADING_STYLE);
  if (kicker === undefined) {
    return [headingShape];
  }
  return [textShape('kicker', 'kicker', kicker, KICKER_BOX, KICKER_STYLE), headingShape];
}

// A title slide, or a closing slide with only a heading: an accent bar, then the texts below
// each other. The heading's box is as tall as its lines, so the subtitle follows it closely.
const BIG_HEADING_TOP = 142;
const BIG_HEADING_MAX_LINES = 3;

function bigHeadingShapes(heading: string, kicker: string | undefined, subtitle: string | undefined, brand: Brand): SlideShape[] {
  const headingHeight = textHeight(heading, BIG_HEADING_STYLE, CONTENT_WIDTH, BIG_HEADING_MAX_LINES, brand);
  const headingBox: Box = { x: MARGIN, y: BIG_HEADING_TOP, width: CONTENT_WIDTH, height: headingHeight };

  const shapes: SlideShape[] = [{ kind: 'rectangle', name: 'accent bar', box: { x: MARGIN, y: 92, width: 72, height: 6 }, color: 'accent' }];
  if (kicker !== undefined) {
    shapes.push(textShape('kicker', 'kicker', kicker, { x: MARGIN, y: 110, width: CONTENT_WIDTH, height: 24 }, KICKER_STYLE));
  }
  shapes.push(textShape('heading', 'heading', heading, headingBox, BIG_HEADING_STYLE));
  if (subtitle !== undefined) {
    const subtitleBox: Box = { x: MARGIN, y: BIG_HEADING_TOP + headingHeight + 16, width: CONTENT_WIDTH, height: 60 };
    shapes.push(textShape('subtitle', 'subtitle', subtitle, subtitleBox, SUBTITLE_STYLE));
  }
  return shapes;
}

const POINT_PITCH = 94;
const POINT_HEIGHT = 70;
const POINT_MAX_LINES = 2;
const POINT_MARK_WIDTH = 6;
const POINT_INDENT = 28;

function pointShapes(points: BriefPoint[], brand: Brand): SlideShape[] {
  return points.flatMap((point, index) => {
    const name = `point ${index + 1}`;
    const top = CONTENT_TOP + index * POINT_PITCH;
    const box: Box = { x: MARGIN + POINT_INDENT, y: top, width: CONTENT_WIDTH - POINT_INDENT, height: POINT_HEIGHT };
    // The coloured mark beside a point is as tall as the point's lines.
    const markHeight = textHeight(point.text, POINT_STYLE, box.width, POINT_MAX_LINES, brand);
    const markBox: Box = { x: MARGIN, y: top, width: POINT_MARK_WIDTH, height: markHeight };
    const mark: SlideShape = { kind: 'rectangle', name: `${name} mark`, box: markBox, color: 'accent' };
    return [mark, textShape('point', name, point.text, box, POINT_STYLE, point.fact_ids)];
  });
}

const VALUE_HEIGHT = 32;
const CATEGORY_HEIGHT = 42;
const BAR_BASELINE = CONTENT_BOTTOM - CATEGORY_HEIGHT - 6;
const TALLEST_BAR = BAR_BASELINE - (LABEL_BOX.y + LABEL_BOX.height + 4 + VALUE_HEIGHT);
const WIDEST_BAR = 120;
const COLUMN_GAP = 12;

// One column per value: the bar, its value above it and its category below the baseline.
function chartShapes(chart: BriefChart): SlideShape[] {
  const shapes: SlideShape[] = [];
  if (chart.unit !== undefined) {
    shapes.push(textShape('chart_unit', 'chart unit', chart.unit, LABEL_BOX, LABEL_STYLE, chart.fact_ids));
  }
  const columnWidth = CONTENT_WIDTH / chart.values.length;
  const textWidth = columnWidth - COLUMN_GAP;
  const barWidth = Math.min(columnWidth * 0.6, WIDEST_BAR);
  const largestValue = Math.max(...chart.values);

  for (const [index, value] of chart.values.entries()) {
    const columnLeft = MARGIN + index * columnWidth;
    const textLeft = columnLeft + COLUMN_GAP / 2;
    const share = largestValue === 0 ? 0 : value / largestValue;
    // A zero is drawn one point high: a visible line on the baseline, not a missing bar.
    const barHeight = Math.max(share * TALLEST_BAR, 1);
    const barTop = BAR_BASELINE - barHeight;
    const number = index + 1;

    const barBox: Box = { x: columnLeft + (columnWidth - barWidth) / 2, y: barTop, width: barWidth, height: barHeight };
    const valueBox: Box = { x: textLeft, y: barTop - VALUE_HEIGHT, width: textWidth, height: VALUE_HEIGHT };
    const categoryBox: Box = { x: textLeft, y: BAR_BASELINE + 6, width: textWidth, height: CATEGORY_HEIGHT };
    shapes.push({ kind: 'rectangle', name: `bar ${number}`, box: barBox, color: 'accent' });
    shapes.push(textShape('chart_value', `value ${number}`, String(value), valueBox, VALUE_STYLE, chart.fact_ids));
    shapes.push(textShape('chart_category', `category ${number}`, chart.categories[index] ?? '', categoryBox, CATEGORY_STYLE, chart.fact_ids));
  }
  return shapes;
}

// Smaller above and below, where the lines' own spacing adds air. Twelve lines need 230.4 of
// the 232 points this leaves.
const CODE_PADDING_ACROSS = 10;
const CODE_PADDING_DOWN = 6;

function codeShapes(code: Extract<BriefSlide, { kind: 'code' }>['code']): SlideShape[] {
  const shapes: SlideShape[] = [];
  if (code.language !== undefined) {
    shapes.push(textShape('code_language', 'code language', code.language, LABEL_BOX, LABEL_STYLE, code.fact_ids));
  }
  const top = LABEL_BOX.y + LABEL_BOX.height + 4;
  const panel: Box = { x: MARGIN, y: top, width: CONTENT_WIDTH, height: CONTENT_BOTTOM - top };
  const codeBox: Box = {
    x: panel.x + CODE_PADDING_ACROSS,
    y: panel.y + CODE_PADDING_DOWN,
    width: panel.width - 2 * CODE_PADDING_ACROSS,
    height: panel.height - 2 * CODE_PADDING_DOWN,
  };
  shapes.push({ kind: 'rectangle', name: 'code panel', box: panel, color: 'tint' });
  shapes.push(textShape('code', 'code', code.text, codeBox, CODE_STYLE, code.fact_ids));
  return shapes;
}

// --- does it fit? -----------------------------------------------------------------------

export function fontFamilyOf(style: TextStyle, brand: Brand): string {
  return style.font === 'code' ? CODE_FONT_FAMILY : brand.fontFamily;
}

function measureFor(style: TextStyle, widthPt: number, brand: Brand) {
  return { face: findFace(fontFamilyOf(style, brand), style.weight), sizePt: style.sizePt, widthPt };
}

// The height of the text's lines, but of `maxLines` at most: a longer text is refused later by
// fitIssues, which sees that it does not fit this height.
function textHeight(text: string, style: TextStyle, widthPt: number, maxLines: number, brand: Brand): number {
  const measure = measureFor(style, widthPt, brand);
  const lineCount = Math.min(countLines(text, measure) ?? 1, maxLines);
  return Math.ceil(lineCount * measure.face.lineHeightEm * style.sizePt);
}

// A refusal names at most this many characters, so its sentence stays short.
const MAX_NAMED_CHARACTERS = 10;

function characterList(characters: string[]): string {
  const named = characters.slice(0, MAX_NAMED_CHARACTERS).map((character) => describeCharacter(character));
  const unnamedCount = characters.length - named.length;
  return named.join(', ') + (unnamedCount > 0 ? ` and ${unnamedCount} more` : '');
}

function fitIssues(shape: TextShape, place: string, brand: Brand): DeckIssue[] {
  const measure = measureFor(shape.style, shape.box.width, brand);
  const missing = undrawableCharacters(shape.text, measure.face);
  if (missing.length > 0) {
    const family = fontFamilyOf(shape.style, brand);
    const message = `${place} uses characters that ${family} cannot draw: ${characterList(missing)}; remove or replace them.`;
    return [{ code: 'characters_not_drawable', message }];
  }
  const lineCount = countLines(shape.text, measure);
  if (lineCount === null) {
    return [{ code: 'text_does_not_fit', message: `${place} holds a word that is wider than its box; shorten or split it.` }];
  }
  const lineHeight = measure.face.lineHeightEm * shape.style.sizePt;
  const linesThatFit = Math.floor(shape.box.height / lineHeight);
  if (lineCount > linesThatFit) {
    const message = `${place} needs ${lineCount} lines but only ${linesThatFit} fit; shorten it.`;
    return [{ code: 'text_does_not_fit', message }];
  }
  return [];
}
