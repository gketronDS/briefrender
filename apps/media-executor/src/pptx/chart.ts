// The digest of a native chart: what the reference's `_chart_digest` (dp:93-125)
// reads through python-pptx, rebuilt from the chart part's XML. Everything comes
// from the values cached in the chart part, never from the embedded workbook.
//
// The reference computes chart_type, then the series, then the categories, then
// the axis titles. Whatever python-pptx raises and the reference does not catch
// fails the whole deck; here that is a DeckReadError('unsupported_chart') whose
// message starts with the shape label the caller passes in.
import { createHash } from 'node:crypto';
import type { Document, Element } from '@xmldom/xmldom';
import { DeckReadError } from '../errors.ts';
import { pythonPptxChartTypeName } from './chart-type.ts';
import { parsePythonFloat, parsePythonInt } from './python-compat.ts';
import { textFrameText } from './text.ts';
import { NS, allChildElements, childElements, descendantElements, firstChildElement, lxmlText } from './xml.ts';

export interface NativeChartDigest {
  chart_type: string | null;
  series: { name: string; values: (number | null)[] }[];
  categories: string[];
  axis_titles: { category: string | null; value: string | null };
}

type DigestSeries = NativeChartDigest['series'][number];

// The 16 plot ("xChart") elements python-pptx recognises in c:plotArea
// (ppx:oxml/chart/chart.py:194-219).
const PLOT_TAGS = new Set<string>([
  'area3DChart', 'areaChart', 'bar3DChart', 'barChart', 'bubbleChart', 'doughnutChart',
  'line3DChart', 'lineChart', 'ofPieChart', 'pie3DChart', 'pieChart', 'radarChart',
  'scatterChart', 'stockChart', 'surface3DChart', 'surfaceChart',
]);

// The plot kinds python-pptx has a Plot class for (ppx:chart/plot.py:236-246).
// These are also the only plot elements with a custom element class, which is
// what lets python-pptx list their series at all.
const PLOT_SUPPORTED_TAGS = new Set<string>([
  'area3DChart', 'areaChart', 'barChart', 'bubbleChart', 'doughnutChart',
  'lineChart', 'pieChart', 'radarChart', 'scatterChart',
]);

// The plot kinds python-pptx has a Series class for (ppx:chart/series.py:245-254):
// the same set without area3DChart.
const SERIES_SUPPORTED_TAGS = new Set<string>([
  'areaChart', 'barChart', 'bubbleChart', 'doughnutChart',
  'lineChart', 'pieChart', 'radarChart', 'scatterChart',
]);

// XY and bubble series keep their values in c:yVal; all others in c:val.
const Y_VALUE_PLOT_TAGS = new Set<string>(['scatterChart', 'bubbleChart']);

// Node.nodeType values (there is no DOM lib).
const TEXT_NODE = 3;
const CDATA_SECTION_NODE = 4;

// The most data points one chart may declare, counting every series' value
// count plus the category count. c:ptCount is a bare number that costs nothing
// to write, so without a limit one attribute in an untrusted deck could make
// the reader build billions of entries. 1,048,576 is the number of rows in one
// Excel worksheet column, far above any real slide chart. The reference has no
// such limit (it would try to build them); this is a known difference.
export const MAX_CHART_POINTS = 1_048_576;

// A running total of the points one chart declares, checked each time a count
// is read and before anything of that length is built.
interface PointBudget {
  declaredSoFar: number;
}

// python-pptx writes this declaration when it re-serialises a part.
const PYTHON_PPTX_XML_DECLARATION = "<?xml version='1.0' encoding='UTF-8' standalone='yes'?>\n";

export function readChartDigest(chart: Document, shapeLabel: string): NativeChartDigest {
  const plotArea = findPlotArea(chart, shapeLabel);
  const plots = plotElements(plotArea);

  const pointBudget: PointBudget = { declaredSoFar: 0 };

  const chartType = readChartType(plots, shapeLabel);
  const series = readSeries(plots, shapeLabel, pointBudget);
  const categories = readCategories(plots, shapeLabel, pointBudget);
  const axisTitles = {
    category: axisTitle(categoryAxis(plotArea)),
    value: axisTitle(valueAxis(plotArea)),
  };

  return { chart_type: chartType, series, categories, axis_titles: axisTitles };
}

// The sha256 of the chart part as python-pptx re-serialises it (ppx:opc/package.py:403-405,
// ppx:opc/oxml.py:56-61), which is what the reference hashes (`chart.part.blob`, dp:263).
// The re-serialised part starts with python-pptx's own declaration in place of
// whatever the file had. This is exact for parts written by python-pptx and by
// PowerPoint; pretty-printed XML still differs, because lxml drops the
// whitespace between elements when python-pptx parses it (a known quirk).
export function chartPartContentHash(chartPartBytes: Uint8Array): string {
  const body = withoutXmlDeclaration(chartPartBytes);
  return createHash('sha256').update(PYTHON_PPTX_XML_DECLARATION, 'utf8').update(body).digest('hex');
}

// --- finding the plots ------------------------------------------------------

function findPlotArea(chart: Document, shapeLabel: string): Element {
  const chartSpace = chart.documentElement;
  const isChartSpace = chartSpace !== null && chartSpace.namespaceURI === NS.c && chartSpace.localName === 'chartSpace';
  const chartElement = isChartSpace ? firstChildElement(chartSpace, NS.c, 'chart') : null;
  const plotArea = chartElement === null ? null : firstChildElement(chartElement, NS.c, 'plotArea');
  if (plotArea === null) {
    throw new DeckReadError('unsupported_chart', `${shapeLabel}: unsupported chart: no plot area`);
  }
  return plotArea;
}

// The plot elements among c:plotArea's children, in document order.
function plotElements(plotArea: Element): Element[] {
  return allChildElements(plotArea).filter((child) => child.namespaceURI === NS.c && PLOT_TAGS.has(tagOf(child)));
}

// --- chart_type -------------------------------------------------------------

// python-pptx reports the type of the first (back-most) plot.
function readChartType(plots: Element[], shapeLabel: string): string | null {
  const firstPlot = plots[0];
  if (firstPlot === undefined) {
    // `plots[0]` raises IndexError, which the reference does not catch.
    throw new DeckReadError('unsupported_chart', `${shapeLabel}: unsupported chart: no plot`);
  }
  if (!PLOT_SUPPORTED_TAGS.has(tagOf(firstPlot))) {
    // PlotFactory raises ValueError, which the reference catches.
    return null;
  }
  try {
    return pythonPptxChartTypeName(firstPlot);
  } catch (error) {
    if (error instanceof DeckReadError) {
      throw new DeckReadError(error.code, `${shapeLabel}: ${error.message}`, { cause: error });
    }
    throw error;
  }
}

// --- series -----------------------------------------------------------------

interface PlotSeries {
  plot: Element;
  ser: Element;
}

// Series come plot by plot in document order, and within a plot sorted by
// c:order/@val (ppx:oxml/chart/plot.py:83-100; the sort is stable, like Python's).
function readSeries(plots: Element[], shapeLabel: string, pointBudget: PointBudget): DigestSeries[] {
  const orderedSeries: PlotSeries[] = [];
  for (const plot of plots) {
    // python-pptx lists the series of every plot element before reading any.
    // Plot kinds without a custom element class cannot list theirs at all
    // (AttributeError), so such a plot fails the deck even with no c:ser.
    if (!PLOT_SUPPORTED_TAGS.has(tagOf(plot))) {
      throw unsupportedChart(shapeLabel, plot);
    }
    const sers = childElements(plot, NS.c, 'ser');
    const sorted = sortBySeriesOrder(sers, plot, shapeLabel);
    orderedSeries.push(...sorted.map((ser) => ({ plot, ser })));
  }

  return orderedSeries.map(({ plot, ser }) => {
    // area3DChart has a Plot class but no Series class (NotImplementedError).
    if (!SERIES_SUPPORTED_TAGS.has(tagOf(plot))) {
      throw unsupportedChart(shapeLabel, plot);
    }
    return { name: seriesName(ser), values: seriesValues(ser, plot, shapeLabel, pointBudget) };
  });
}

function sortBySeriesOrder(sers: Element[], plot: Element, shapeLabel: string): Element[] {
  const keyed = sers.map((ser) => {
    const orderElement = firstChildElement(ser, NS.c, 'order');
    const orderText = orderElement?.hasAttribute('val') ? orderElement.getAttribute('val') : null;
    const order = orderText === null ? 'not_an_int' : parsePythonInt(orderText);
    if (order === 'not_an_int') {
      throw unsupportedChartData(shapeLabel, plot, 'a series has no valid c:order');
    }
    return { ser, order };
  });
  keyed.sort((left, right) => left.order - right.order);
  return keyed.map(({ ser }) => ser);
}

// The first text of `./c:tx//c:pt/c:v`, so only a cached name counts; a literal
// `<c:tx><c:v>` or no name at all gives "" (ppx:chart/series.py:42-50).
function seriesName(ser: Element): string {
  const names = childElements(ser, NS.c, 'tx')
    .flatMap((tx) => descendantElements(tx, NS.c, 'pt'))
    .flatMap((pt) => childElements(pt, NS.c, 'v'))
    .map(firstTextRun)
    .filter((text) => text !== null);
  return names[0] ?? '';
}

// One value per index 0..ptCount-1 (ppx:oxml/chart/series.py:86-103). An index
// with no c:pt is null. A value that is not finite is null too: the reference
// stores inf and nan, and its JSON output writes them as null.
function seriesValues(ser: Element, plot: Element, shapeLabel: string, pointBudget: PointBudget): (number | null)[] {
  const valuesTag = Y_VALUE_PLOT_TAGS.has(tagOf(plot)) ? 'yVal' : 'val';
  const valuesElement = firstChildElement(ser, NS.c, valuesTag);
  if (valuesElement === null) {
    return [];
  }

  const pointCount = cachedValueCount(valuesElement, plot, shapeLabel);
  reserveChartPoints(pointBudget, pointCount, shapeLabel);
  const pointsByIndex = pointsByXPathIndex(valuesElement);
  const values: (number | null)[] = [];
  for (let idx = 0; idx < pointCount; idx += 1) {
    const point = pointsByIndex.get(idx);
    if (point === undefined) {
      values.push(null);
      continue;
    }
    const value = pointValue(point, plot, shapeLabel);
    values.push(Number.isFinite(value) ? value : null);
  }
  return values;
}

// The first `.//c:ptCount/@val`, read with Python's int(); 0 when there is
// none (no cache). A negative count gives no values, like Python's range().
function cachedValueCount(valuesElement: Element, plot: Element, shapeLabel: string): number {
  const counted = descendantElements(valuesElement, NS.c, 'ptCount').find((ptCount) => ptCount.hasAttribute('val'));
  if (counted === undefined) {
    return 0;
  }
  const count = parsePythonInt(counted.getAttribute('val') ?? '');
  if (count === 'not_an_int') {
    throw unsupportedChartData(shapeLabel, plot, 'a point count is not a number');
  }
  return count;
}

// python-pptx finds point N with the XPath `.//c:pt[@idx=N]`, which compares
// numerically: idx="1.0" and idx=" 1 " both match 1. The first match wins.
function pointsByXPathIndex(valuesElement: Element): Map<number, Element> {
  const pointsByIndex = new Map<number, Element>();
  for (const point of descendantElements(valuesElement, NS.c, 'pt')) {
    const idx = xpathNumber(point.getAttribute('idx') ?? '');
    if (!pointsByIndex.has(idx)) {
      pointsByIndex.set(idx, point);
    }
  }
  return pointsByIndex;
}

// `float(pt.v.text)`: a point without c:v, with an empty c:v or with text that
// float() refuses makes python-pptx raise, which fails the deck.
function pointValue(point: Element, plot: Element, shapeLabel: string): number {
  const v = firstChildElement(point, NS.c, 'v');
  const text = v === null ? null : lxmlText(v);
  if (text === null) {
    throw unsupportedChartData(shapeLabel, plot, 'a point has no value');
  }
  const value = parsePythonFloat(text);
  if (value === 'not_a_float') {
    throw unsupportedChartData(shapeLabel, plot, 'a point value is not a number');
  }
  return value;
}

// --- categories -------------------------------------------------------------

// The categories of the first plot (ppx:oxml/chart/plot.py:28-67). The
// reference catches ValueError here, so a plot kind python-pptx cannot read or
// an index or count that int() refuses gives [] rather than failing the deck.
function readCategories(plots: Element[], shapeLabel: string, pointBudget: PointBudget): string[] {
  if (plots.some((plot) => !PLOT_SUPPORTED_TAGS.has(tagOf(plot)))) {
    return [];
  }
  const firstPlot = plots[0];
  if (firstPlot === undefined) {
    return [];
  }

  const pointsByIndex = categoryPointsByIndex(firstPlot, shapeLabel);
  if (pointsByIndex === 'not_an_int') {
    return [];
  }
  const count = categoryCount(firstPlot, shapeLabel);
  if (count === 'not_an_int') {
    return [];
  }
  reserveChartPoints(pointBudget, count, shapeLabel);

  const labels: string[] = [];
  for (let idx = 0; idx < count; idx += 1) {
    const point = pointsByIndex.get(idx);
    labels.push(point === undefined ? '' : categoryLabel(point, firstPlot, shapeLabel));
  }
  return labels;
}

// The c:pt elements of the first series' (document order, not c:order) c:cat:
// those of the leaf level `c:lvl[1]` in a multi-level cache, otherwise every
// c:pt below c:cat. Keyed by int(@idx); a later duplicate index wins.
function categoryPointsByIndex(plot: Element, shapeLabel: string): Map<number, Element> | 'not_an_int' {
  const firstSer = firstChildElement(plot, NS.c, 'ser');
  const cats = firstSer === null ? [] : childElements(firstSer, NS.c, 'cat');

  const leafLevelPoints = cats.flatMap(firstLevelPoints);
  const points = leafLevelPoints.length > 0 ? leafLevelPoints : cats.flatMap((cat) => descendantElements(cat, NS.c, 'pt'));

  const pointsByIndex = new Map<number, Element>();
  for (const point of points) {
    if (!point.hasAttribute('idx')) {
      throw unsupportedChartData(shapeLabel, plot, 'a category has no index');
    }
    const idx = parsePythonInt(point.getAttribute('idx') ?? '');
    if (idx === 'not_an_int') {
      return 'not_an_int';
    }
    pointsByIndex.set(idx, point);
  }
  return pointsByIndex;
}

// XPath `c:cat//c:lvl[1]/c:pt`: under c:cat and each of its descendants, the
// first c:lvl child, and that level's c:pt children, in document order.
function firstLevelPoints(cat: Element): Element[] {
  const holders = [cat, ...allDescendants(cat)];
  return holders.flatMap((holder) => {
    const firstLevel = firstChildElement(holder, NS.c, 'lvl');
    return firstLevel === null ? [] : childElements(firstLevel, NS.c, 'pt');
  });
}

// The first `./c:ser//c:cat//c:ptCount` of the plot (any series), read with
// int(); 0 when there is none.
function categoryCount(plot: Element, shapeLabel: string): number | 'not_an_int' {
  const ptCounts = childElements(plot, NS.c, 'ser')
    .flatMap((ser) => descendantElements(ser, NS.c, 'cat'))
    .flatMap((cat) => descendantElements(cat, NS.c, 'ptCount'));
  const firstPtCount = ptCounts[0];
  if (firstPtCount === undefined) {
    return 0;
  }
  if (!firstPtCount.hasAttribute('val')) {
    throw unsupportedChartData(shapeLabel, plot, 'a category count has no value');
  }
  return parsePythonInt(firstPtCount.getAttribute('val') ?? '');
}

// `str(Category(pt))`, which is `str(pt.v.text)`: an empty c:v reads as the
// string "None", a quirk of the reference that is kept.
function categoryLabel(point: Element, plot: Element, shapeLabel: string): string {
  const v = firstChildElement(point, NS.c, 'v');
  if (v === null) {
    throw unsupportedChartData(shapeLabel, plot, 'a category has no value');
  }
  return lxmlText(v) ?? 'None';
}

// --- axis titles ------------------------------------------------------------

// The first c:catAx, else the first c:dateAx, else the first c:valAx
// (ppx:chart/chart.py:26-44). A pie chart has none.
function categoryAxis(plotArea: Element): Element | null {
  return (
    firstChildElement(plotArea, NS.c, 'catAx') ??
    firstChildElement(plotArea, NS.c, 'dateAx') ??
    firstChildElement(plotArea, NS.c, 'valAx')
  );
}

// The second c:valAx when there are two or more (an XY chart's first one is
// its category axis), otherwise the only one (ppx:chart/chart.py:180-191).
function valueAxis(plotArea: Element): Element | null {
  const valueAxes = childElements(plotArea, NS.c, 'valAx');
  const index = valueAxes.length > 1 ? 1 : 0;
  return valueAxes[index] ?? null;
}

// No axis or no c:title gives null. Otherwise the title's rich text; python-pptx
// replaces a missing c:rich (for example a c:strRef cell reference) with an
// empty one, so that reads as "".
function axisTitle(axis: Element | null): string | null {
  if (axis === null) {
    return null;
  }
  const title = firstChildElement(axis, NS.c, 'title');
  if (title === null) {
    return null;
  }
  const tx = firstChildElement(title, NS.c, 'tx');
  const rich = tx === null ? null : firstChildElement(tx, NS.c, 'rich');
  if (rich === null) {
    return '';
  }
  return textFrameText(rich);
}

// --- the point limit ----------------------------------------------------------

// Adds a declared count to the chart's running total and refuses the chart as
// soon as the total passes MAX_CHART_POINTS. A negative count adds nothing,
// as it builds nothing (Python's range() of a negative number is empty).
function reserveChartPoints(pointBudget: PointBudget, declaredCount: number, shapeLabel: string): void {
  pointBudget.declaredSoFar += Math.max(declaredCount, 0);
  if (pointBudget.declaredSoFar > MAX_CHART_POINTS) {
    throw new DeckReadError('too_large', `${shapeLabel}: chart declares more than 1,048,576 data points`);
  }
}

// --- small helpers ------------------------------------------------------------

function withoutXmlDeclaration(bytes: Uint8Array): Uint8Array {
  let start = 0;
  // An optional UTF-8 byte-order mark.
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    start = 3;
  }
  // An optional `<?xml ...?>` declaration and the whitespace after it.
  if (startsWithAscii(bytes, start, '<?xml') && isXmlWhitespaceByte(bytes[start + 5])) {
    const declarationEnd = indexOfAscii(bytes, '?>', start);
    if (declarationEnd !== -1) {
      start = declarationEnd + 2;
      while (start < bytes.length && isXmlWhitespaceByte(bytes[start])) {
        start += 1;
      }
    }
  }
  return bytes.subarray(start);
}

function startsWithAscii(bytes: Uint8Array, offset: number, text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[offset + i] !== text.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

function indexOfAscii(bytes: Uint8Array, text: string, from: number): number {
  for (let offset = from; offset + text.length <= bytes.length; offset += 1) {
    if (startsWithAscii(bytes, offset, text)) {
      return offset;
    }
  }
  return -1;
}

// XML whitespace: space, tab, carriage return, line feed.
function isXmlWhitespaceByte(byte: number | undefined): boolean {
  return byte === 0x20 || byte === 0x09 || byte === 0x0d || byte === 0x0a;
}

// XPath 1.0 `number()` of a string: XML whitespace around an optional minus
// sign and decimal digits with an optional fraction. Anything else is NaN,
// which equals no index.
function xpathNumber(text: string): number {
  const trimmed = text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
  if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed)) {
    return Number.NaN;
  }
  return Number(trimmed);
}

// The first run of text (text and CDATA nodes) directly inside an element,
// as XPath `text()` gives it; null when the element holds no text.
function firstTextRun(element: Element): string | null {
  let run = '';
  for (let node = element.firstChild; node !== null; node = node.nextSibling) {
    const isText = node.nodeType === TEXT_NODE || node.nodeType === CDATA_SECTION_NODE;
    if (isText) {
      run += node.nodeValue ?? '';
    } else if (run !== '') {
      return run;
    }
  }
  return run === '' ? null : run;
}

// xmldom types localName as nullable; every element read here has one.
function tagOf(element: Element): string {
  return element.localName ?? '';
}

function allDescendants(element: Element): Element[] {
  return allChildElements(element).flatMap((child) => [child, ...allDescendants(child)]);
}

function unsupportedChart(shapeLabel: string, plot: Element): DeckReadError {
  return new DeckReadError('unsupported_chart', `${shapeLabel}: unsupported chart ${tagOf(plot)}`);
}

function unsupportedChartData(shapeLabel: string, plot: Element, reason: string): DeckReadError {
  return new DeckReadError('unsupported_chart', `${shapeLabel}: unsupported chart ${tagOf(plot)}: ${reason}`);
}
