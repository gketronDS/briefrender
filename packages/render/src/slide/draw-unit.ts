// One slide without a picture -> its drawing: the background, rectangles and lines of text,
// broken and placed. Pure. The `brief` command runs it to refuse a brief whose text does not
// fit, and the compiler runs it again on deck.json, whose texts may have been edited since.
// Text that does not fit is refused with a sentence; it is never shrunk or cut.
import { readDrawnChart, chartValueText } from '../../../contracts/src/drawn-deck.ts';
import type { DrawnChart } from '../../../contracts/src/drawn-deck.ts';
import type { DeckBrand, VisualElement } from '../../../contracts/src/deck.ts';
import { describeCharacter, quoted } from '../../../contracts/src/printable-text.ts';
import type { PlacedPicture, SlideDrawing } from '../../../contracts/src/render-manifest.ts';
import { isSafeRelativePath } from '../../../contracts/src/safe-path.ts';
import { mixColors } from './colors.ts';
import {
  CHART_CATEGORY_STYLE,
  CHART_VALUE_STYLE,
  CODE_STYLE,
  faceOf,
  LABEL_STYLE,
  POINT_INDENT,
  SIDE_CODE_STYLE,
  SLIDE_HEIGHT_PT,
  SLIDE_WIDTH_PT,
  TEXT_STYLES,
} from './layout.ts';
import type { Box, TextRole, TextStyle } from './layout.ts';
import { breakLines, codeLines, undrawableCharacters } from './text-fit.ts';
import type { FontFace } from './text-fit.ts';

export type DrawProblemCode = 'text_does_not_fit' | 'characters_not_drawable' | 'element_not_drawable';

export interface DrawProblem {
  code: DrawProblemCode;
  elementId: string;
  // For people: 'heading', 'point 2', 'category 1'.
  name: string;
  // The rest of a sentence that starts with the name: 'needs 3 lines but only 2 fit; shorten it.'
  problem: string;
}

export type UnitDrawing =
  // `faces`: the fonts the texts use. The logo is the same on every slide, so the caller adds it.
  | { status: 'drawn'; drawing: SlideDrawing; faces: Set<FontFace> }
  | { status: 'refused'; problems: DrawProblem[] };

// Far above what a brief can ask for (7 elements); they keep a hostile deck.json from growing
// the filter graph without end.
// The number of elements is checked by the caller (drawScene), before it looks them up.
export const MAX_ELEMENTS = 30;
const MAX_TEXT_LENGTH = 2_000;
const MAX_LINES = 120;
const MAX_RECTANGLES = 60;
const MAX_PICTURES = 4;

interface Rectangle {
  box: Box;
  color: string;
}

interface Text {
  name: string;
  text: string;
  box: Box;
  style: TextStyle;
}

// What one element draws, before its texts are broken into lines.
interface Parts {
  rectangles: Rectangle[];
  texts: Text[];
  pictures?: PlacedPicture[];
}

// The size in pixels of each picture that could be read, by its path in the job folder.
export type PictureSizes = ReadonlyMap<string, { width: number; height: number }>;

// A small file can unpack to an enormous picture; FFmpeg would have to hold it in memory.
export const MAX_PICTURE_SIDE_PX = 4000;

// The brand's font must be a supported one (isSupportedFamily); the caller checks it once.
export function drawUnit(elements: VisualElement[], brand: DeckBrand, pictureSizes: PictureSizes): UnitDrawing {
  const drawing: SlideDrawing = { background_color: brand.colors.background.toLowerCase(), rectangles: [], texts: [], logo: null };
  const faces = new Set<FontFace>();
  const problems: DrawProblem[] = [];
  const pictures: PlacedPicture[] = [];
  for (const [index, element] of elements.entries()) {
    const name = elementName(elements, index);
    const parts = elementParts(element, name, brand, pictureSizes);
    if ('problem' in parts) {
      problems.push(parts);
      continue;
    }
    for (const rectangle of parts.rectangles) {
      drawing.rectangles.push({ ...frameRect(rectangle.box), color: rectangle.color.toLowerCase() });
    }
    for (const text of parts.texts) {
      const lines = fittingLines(text, brand);
      if (!Array.isArray(lines)) {
        problems.push({ ...lines, elementId: element.id, name: text.name });
        continue;
      }
      faces.add(faceOf(text.style, brand.font_family));
      drawing.texts.push(...placedLines(text, lines, brand));
    }
    pictures.push(...(parts.pictures ?? []));
    if (drawing.texts.length > MAX_LINES || drawing.rectangles.length > MAX_RECTANGLES || pictures.length > MAX_PICTURES) {
      problems.push(notDrawable(element, name, 'puts more on the slide than can be drawn; remove some of it.'));
      break;
    }
  }
  if (pictures.length > 0) {
    drawing.pictures = pictures;
  }
  return problems.length > 0 ? { status: 'refused', problems } : { status: 'drawn', drawing, faces };
}

// 'heading', or 'point 2' for a role that may occur more than once.
function elementName(elements: VisualElement[], index: number): string {
  const role = elements[index]?.role ?? 'element';
  const sameRoleBefore = elements.slice(0, index).filter((element) => element.role === role).length;
  const isOneOfMany = role === 'point' || sameRoleBefore > 0;
  if (role === 'title') {
    return 'heading'; // what a brief calls it
  }
  if (role === 'side_code') {
    return 'code';
  }
  const shownRole = isTextRole(role) || role === 'chart' || role === 'code' || role === 'picture' ? role : 'element';
  return isOneOfMany ? `${shownRole} ${sameRoleBefore + 1}` : shownRole;
}

function isTextRole(role: string): role is TextRole {
  return Object.hasOwn(TEXT_STYLES, role);
}

function notDrawable(element: VisualElement, name: string, problem: string): DrawProblem {
  return { code: 'element_not_drawable', elementId: element.id, name, problem };
}

// --- the elements --------------------------------------------------------------------------

function elementParts(element: VisualElement, name: string, brand: DeckBrand, pictureSizes: PictureSizes): Parts | DrawProblem {
  const box = slideBox(element);
  if (box === null) {
    return notDrawable(element, name, 'has a box that is not inside the slide.');
  }
  if (element.role === 'chart') {
    const chart = readDrawnChart(element);
    if (chart === null) {
      return notDrawable(element, name, 'has no chart data that can be drawn (one list of values, none below zero, with a category for each).');
    }
    return chartParts(chart, box, brand) ?? notDrawable(element, name, 'has a box that is too low for a chart.');
  }
  const text = element.text ?? '';
  if (text.trim() === '') {
    return notDrawable(element, name, 'has no text; write one, or remove the element from its slide.');
  }
  if (text.length > MAX_TEXT_LENGTH) {
    return { code: 'text_does_not_fit', elementId: element.id, name, problem: `is longer than ${MAX_TEXT_LENGTH} characters; shorten it.` };
  }
  if (element.role === 'code') {
    return codeParts(text, element.code_language, box, brand, CODE_STYLE);
  }
  if (element.role === 'side_code') {
    return codeParts(text, element.code_language, box, brand, SIDE_CODE_STYLE);
  }
  if (element.role === 'picture') {
    return pictureParts(element, name, text, box, brand, pictureSizes);
  }
  if (element.role === undefined || !isTextRole(element.role)) {
    return notDrawable(element, name, `has the role ${quoted(element.role ?? '')}, which cannot be drawn.`);
  }
  return textParts(element.role, name, text, box, brand);
}

// The element's box in points, or null when it is empty or reaches outside the slide.
function slideBox(element: VisualElement): Box | null {
  const { x, y, w, h } = element.bbox;
  // The boxes in deck.json are rounded fractions, so an edge may be a hair outside.
  const rounding = 1e-4;
  const isInside = x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= 1 + rounding && y + h <= 1 + rounding;
  if (!isInside) {
    return null;
  }
  return { x: x * SLIDE_WIDTH_PT, y: y * SLIDE_HEIGHT_PT, width: w * SLIDE_WIDTH_PT, height: h * SLIDE_HEIGHT_PT };
}

const POINT_MARK_WIDTH = 6;
const TITLE_BAR = { width: 72, height: 6, above: 50 };

// Some texts come with a coloured rectangle: a bar above a title, a mark beside a point.
function textParts(role: TextRole, name: string, text: string, box: Box, brand: DeckBrand): Parts {
  const texts: Text[] = [{ name, text, box, style: TEXT_STYLES[role] }];
  const color = brand.colors.accent;
  if (role === 'title') {
    const bar: Box = { x: box.x, y: Math.max(box.y - TITLE_BAR.above, 0), width: TITLE_BAR.width, height: TITLE_BAR.height };
    return { rectangles: [{ box: bar, color }], texts };
  }
  if (role === 'point') {
    const { sizePt } = TEXT_STYLES.point;
    const face = faceOf(TEXT_STYLES.point, brand.font_family);
    const lineCount = breakLines(text, { face, sizePt, widthPt: box.width })?.length ?? 1;
    // As tall as the point's lines. (Lines that do not fit are refused when they are placed.)
    const height = Math.min(Math.ceil(lineCount * face.lineHeightEm * sizePt), box.height);
    const mark: Box = { x: Math.max(box.x - POINT_INDENT, 0), y: box.y, width: POINT_MARK_WIDTH, height };
    return { rectangles: [{ box: mark, color }], texts };
  }
  return { rectangles: [], texts };
}

// Charts and code blocks start with a label: the unit or the language.
const LABEL_HEIGHT = 22;
const LABEL_GAP = 4;

function labelBox(box: Box): Box {
  return { ...box, height: Math.min(LABEL_HEIGHT, box.height) };
}

const VALUE_HEIGHT = 32;
const CATEGORY_HEIGHT = 42;
const CATEGORY_GAP = 6;
const LOWEST_FULL_BAR = 20;
const WIDEST_BAR = 120;
const COLUMN_GAP = 12;

// One column per value: the bar, its value above it and its category below the baseline.
// Null when the box leaves no height for the bars.
function chartParts(chart: DrawnChart, box: Box, brand: DeckBrand): Parts | null {
  const barsTop = box.y + LABEL_HEIGHT + LABEL_GAP + VALUE_HEIGHT;
  const baseline = box.y + box.height - CATEGORY_HEIGHT - CATEGORY_GAP;
  const tallestBar = baseline - barsTop;
  if (tallestBar < LOWEST_FULL_BAR) {
    return null;
  }
  const parts: Parts = { rectangles: [], texts: [] };
  if (chart.unit !== null) {
    parts.texts.push({ name: 'chart unit', text: chart.unit, box: labelBox(box), style: LABEL_STYLE });
  }
  const columnWidth = box.width / chart.values.length;
  const textWidth = columnWidth - COLUMN_GAP;
  const barWidth = Math.min(columnWidth * 0.6, WIDEST_BAR);
  const largestValue = Math.max(...chart.values);

  for (const [index, value] of chart.values.entries()) {
    const columnLeft = box.x + index * columnWidth;
    const textLeft = columnLeft + COLUMN_GAP / 2;
    const share = largestValue === 0 ? 0 : value / largestValue;
    // A zero is drawn one point high: a visible line on the baseline, not a missing bar.
    const barHeight = Math.max(share * tallestBar, 1);
    const barTop = baseline - barHeight;
    const number = index + 1;

    const barBox: Box = { x: columnLeft + (columnWidth - barWidth) / 2, y: barTop, width: barWidth, height: barHeight };
    const valueBox: Box = { x: textLeft, y: barTop - VALUE_HEIGHT, width: textWidth, height: VALUE_HEIGHT };
    const categoryBox: Box = { x: textLeft, y: baseline + CATEGORY_GAP, width: textWidth, height: CATEGORY_HEIGHT };
    parts.rectangles.push({ box: barBox, color: brand.colors.accent });
    parts.texts.push({ name: `value ${number}`, text: chartValueText(value), box: valueBox, style: CHART_VALUE_STYLE });
    parts.texts.push({ name: `category ${number}`, text: chart.categories[index] ?? '', box: categoryBox, style: CHART_CATEGORY_STYLE });
  }
  return parts;
}

// Smaller above and below, where the lines' own spacing adds air. Twelve lines need 230.4 of
// the 232 points this leaves on a brief's slide.
const CODE_PADDING_ACROSS = 10;
const CODE_PADDING_DOWN = 6;
// How much of the muted colour the panel behind code has.
const PANEL_TINT = 0.14;

function codeParts(text: string, label: string | undefined, box: Box, brand: DeckBrand, style: TextStyle): Parts {
  const { background, muted } = brand.colors;
  const panelTop = LABEL_HEIGHT + LABEL_GAP;
  // Never below zero, so a box that is too small ends as a text that does not fit.
  const panel: Box = { x: box.x, y: box.y + panelTop, width: box.width, height: Math.max(box.height - panelTop, 0) };
  const codeBox: Box = {
    x: panel.x + CODE_PADDING_ACROSS,
    y: panel.y + CODE_PADDING_DOWN,
    width: panel.width - 2 * CODE_PADDING_ACROSS,
    height: panel.height - 2 * CODE_PADDING_DOWN,
  };
  const texts: Text[] = [{ name: 'code', text, box: codeBox, style }];
  if (label !== undefined) {
    texts.unshift({ name: 'code label', text: label, box: labelBox(box), style: LABEL_STYLE });
  }
  return { rectangles: [{ box: panel, color: mixColors(background, muted, PANEL_TINT) }], texts };
}

// Two lines of the sentence under a picture, and the space above them.
const SENTENCE_HEIGHT = 40;
const SENTENCE_GAP = 6;
// A thin edge, so that a white picture does not melt into a white slide.
const PICTURE_EDGE = 1;
const SMALLEST_PICTURE = 24;
const EDGE_TINT = 0.5;

// The picture as large as its box allows, in its own proportions, with its sentence right below.
function pictureParts(element: VisualElement, name: string, text: string, box: Box, brand: DeckBrand, pictureSizes: PictureSizes): Parts | DrawProblem {
  const path = element.raster?.path ?? null;
  const size = path === null || !isSafeRelativePath(path) ? undefined : pictureSizes.get(path);
  const isUsable = size !== undefined && [size.width, size.height].every((side) => Number.isInteger(side) && side >= 1 && side <= MAX_PICTURE_SIDE_PX);
  const sha256 = element.raster?.sha256 ?? '';
  if (path === null || size === undefined || !isUsable || !/^[0-9a-f]{64}$/.test(sha256)) {
    return notDrawable(element, name, `is missing, is not a PNG file, or is more than ${MAX_PICTURE_SIDE_PX} pixels on a side; run the brief step again.`);
  }
  const heightForPicture = box.height - SENTENCE_GAP - SENTENCE_HEIGHT;
  const scale = Math.min(box.width / size.width, heightForPicture / size.height);
  const shown: Box = { x: 0, y: box.y, width: size.width * scale, height: size.height * scale };
  shown.x = box.x + (box.width - shown.width) / 2;
  // A strip a hundred times as long as it is high would be a line, not a picture.
  if (shown.width < SMALLEST_PICTURE || shown.height < SMALLEST_PICTURE) {
    return notDrawable(element, name, 'is too long and narrow to be seen on a slide; cut it to the part that matters.');
  }
  const { background, muted } = brand.colors;
  const edge: Box = {
    x: Math.max(shown.x - PICTURE_EDGE, 0),
    y: Math.max(shown.y - PICTURE_EDGE, 0),
    width: shown.width + 2 * PICTURE_EDGE,
    height: shown.height + 2 * PICTURE_EDGE,
  };
  const sentence: Box = { x: box.x, y: shown.y + shown.height + SENTENCE_GAP, width: box.width, height: SENTENCE_HEIGHT };
  return {
    // The second one is what shows through a transparent picture.
    rectangles: [{ box: edge, color: mixColors(background, muted, EDGE_TINT) }, { box: shown, color: background }],
    texts: [{ name: 'the sentence under the picture', text, box: sentence, style: LABEL_STYLE }],
    pictures: [{ picture: { path, sha256, width_px: size.width, height_px: size.height }, rect: frameRect(shown) }],
  };
}

// --- lines ---------------------------------------------------------------------------------

// The text's lines, or why it cannot be drawn in its box.
function fittingLines(text: Text, brand: DeckBrand): string[] | Pick<DrawProblem, 'code' | 'problem'> {
  const { style, box } = text;
  const face = faceOf(style, brand.font_family);
  const missing = undrawableCharacters(text.text, face);
  if (missing.length > 0) {
    const problem = `uses characters that ${face.family} cannot draw: ${characterList(missing)}; remove or replace them.`;
    return { code: 'characters_not_drawable', problem };
  }
  const measure = { face, sizePt: style.sizePt, widthPt: box.width };
  const lines = style.font === 'code' ? codeLines(text.text, measure) : breakLines(text.text, measure);
  if (lines === null) {
    const tooWide = style.font === 'code' ? 'has a line that is wider than its box; break it.' : 'holds a word that is wider than its box; shorten or split it.';
    return { code: 'text_does_not_fit', problem: tooWide };
  }
  const linesThatFit = Math.max(Math.floor(box.height / (face.lineHeightEm * style.sizePt)), 0);
  if (lines.length > linesThatFit) {
    return { code: 'text_does_not_fit', problem: `needs ${lines.length} lines but only ${linesThatFit} fit; shorten it.` };
  }
  return lines;
}

// A refusal names at most this many characters, so its sentence stays short.
const MAX_NAMED_CHARACTERS = 10;

function characterList(characters: string[]): string {
  const named = characters.slice(0, MAX_NAMED_CHARACTERS).map((character) => describeCharacter(character));
  const unnamedCount = characters.length - named.length;
  return named.join(', ') + (unnamedCount > 0 ? ` and ${unnamedCount} more` : '');
}

// The first baseline is one font size below the box's top, whatever the font; each next line is
// one line height further down. Empty lines take their place but are not drawn.
function placedLines(text: Text, lines: string[], brand: DeckBrand): SlideDrawing['texts'] {
  const { box, style } = text;
  const face = faceOf(style, brand.font_family);
  const x = style.align === 'center' ? box.x + box.width / 2 : box.x;
  const placed: SlideDrawing['texts'] = [];
  for (const [index, line] of lines.entries()) {
    if (line.trim() === '') {
      continue;
    }
    const baseline = box.y + style.sizePt + index * face.lineHeightEm * style.sizePt;
    placed.push({
      text: line,
      font_file: face.fileName,
      font_size: rounded(style.sizePt / SLIDE_HEIGHT_PT),
      color: brand.colors[style.color].toLowerCase(),
      align: style.align,
      x: rounded(x / SLIDE_WIDTH_PT),
      baseline_y: rounded(baseline / SLIDE_HEIGHT_PT),
    });
  }
  return placed;
}

// --- fractions of the frame ----------------------------------------------------------------

// Six decimals are a few thousandths of a pixel, and keep the files readable.
export function rounded(share: number): number {
  return Math.round(share * 1e6) / 1e6;
}

export function frameRect(box: Box): { x: number; y: number; w: number; h: number } {
  const x = rounded(box.x / SLIDE_WIDTH_PT);
  const y = rounded(box.y / SLIDE_HEIGHT_PT);
  // An edge that rounding puts a hair outside the slide is put back on it.
  const w = Math.min(rounded(box.width / SLIDE_WIDTH_PT), 1 - x);
  const h = Math.min(rounded(box.height / SLIDE_HEIGHT_PT), 1 - y);
  return { x, y, w, h };
}
