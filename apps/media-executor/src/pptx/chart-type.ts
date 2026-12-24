// The chart-type name python-pptx reports for a plot element
// (`PlotTypeInspector`, ppx:chart/plot.py:253-412; the names are members of
// XL_CHART_TYPE in ppx:enum/chart.py).
//
// The reference reads `chart.chart_type.name` inside `except (ValueError,
// AttributeError)` (dp:95-98), so how python-pptx fails decides the outcome:
// - a ValueError (an unknown plot kind, or a barDir that is neither "bar" nor
//   "col") is caught: the result is null;
// - a KeyError (a grouping the plot kind has no name for), an IndexError (a
//   radar or scatter chart without its style element) or an InvalidXmlError
//   (a missing c:barDir, a c:bubble3D value that is not a boolean) is not
//   caught and fails the whole deck: here a DeckReadError('unsupported_chart').
//   Its message names the plot; the caller adds which shape it belongs to.
import type { Element } from '@xmldom/xmldom';
import { DeckReadError } from '../errors.ts';
import { NS, childElements, firstChildElement } from './xml.ts';

type Grouping = 'clustered' | 'percentStacked' | 'stacked' | 'standard';

// grouping value -> chart-type name, per plot kind. Groupings missing from a
// table are the KeyError case (for example "standard" for a bar chart).
const AREA_BY_GROUPING = new Map<string, string>([
  ['standard', 'AREA'],
  ['stacked', 'AREA_STACKED'],
  ['percentStacked', 'AREA_STACKED_100'],
]);
const AREA_3D_BY_GROUPING = new Map<string, string>([
  ['standard', 'THREE_D_AREA'],
  ['stacked', 'THREE_D_AREA_STACKED'],
  ['percentStacked', 'THREE_D_AREA_STACKED_100'],
]);
const BAR_BY_GROUPING = new Map<string, string>([
  ['clustered', 'BAR_CLUSTERED'],
  ['stacked', 'BAR_STACKED'],
  ['percentStacked', 'BAR_STACKED_100'],
]);
const COLUMN_BY_GROUPING = new Map<string, string>([
  ['clustered', 'COLUMN_CLUSTERED'],
  ['stacked', 'COLUMN_STACKED'],
  ['percentStacked', 'COLUMN_STACKED_100'],
]);
const LINE_MARKERS_BY_GROUPING = new Map<string, string>([
  ['standard', 'LINE_MARKERS'],
  ['stacked', 'LINE_MARKERS_STACKED'],
  ['percentStacked', 'LINE_MARKERS_STACKED_100'],
]);
const LINE_BY_GROUPING = new Map<string, string>([
  ['standard', 'LINE'],
  ['stacked', 'LINE_STACKED'],
  ['percentStacked', 'LINE_STACKED_100'],
]);

export function pythonPptxChartTypeName(plot: Element): string | null {
  if (plot.namespaceURI !== NS.c) {
    return null;
  }
  switch (plot.localName) {
    case 'areaChart':
      return byGrouping(plot, AREA_BY_GROUPING, 'standard');
    case 'area3DChart':
      return byGrouping(plot, AREA_3D_BY_GROUPING, 'standard');
    case 'barChart':
      return barChartType(plot);
    case 'bubbleChart':
      return bubbleChartType(plot);
    case 'doughnutChart':
      return hasExplodedSeries(plot) ? 'DOUGHNUT_EXPLODED' : 'DOUGHNUT';
    case 'lineChart':
      return lineChartType(plot);
    case 'pieChart':
      return hasExplodedSeries(plot) ? 'PIE_EXPLODED' : 'PIE';
    case 'radarChart':
      return radarChartType(plot);
    case 'scatterChart':
      return scatterChartType(plot);
    default:
      // PlotFactory raises ValueError for every other plot kind (3D bar,
      // stock, surface, bar-of-pie and so on): caught, so null.
      return null;
  }
}

function barChartType(barChart: Element): string | null {
  const barDir = firstChildElement(barChart, NS.c, 'barDir');
  if (barDir === null) {
    throw unsupportedPlot(barChart, 'it has no c:barDir');
  }
  // `val` defaults to "col" when the attribute is absent.
  const direction = attributeOrNull(barDir, 'val') ?? 'col';
  if (direction === 'bar') {
    return byGrouping(barChart, BAR_BY_GROUPING, 'clustered');
  }
  if (direction === 'col') {
    return byGrouping(barChart, COLUMN_BY_GROUPING, 'clustered');
  }
  // python-pptx raises ValueError("invalid barChart.barDir value"): caught.
  return null;
}

function bubbleChartType(bubbleChart: Element): string {
  // Only the first series' c:bubble3D counts (`c:ser/c:bubble3D`).
  const firstBubble3D = seriesChildren(bubbleChart, 'bubble3D')[0];
  if (firstBubble3D === undefined) {
    return 'BUBBLE';
  }
  const value = attributeOrNull(firstBubble3D, 'val');
  // A c:bubble3D without `val` means true (CT_Boolean's default).
  if (value === null || value === '1' || value === 'true') {
    return 'BUBBLE_THREE_D_EFFECT';
  }
  if (value === '0' || value === 'false') {
    return 'BUBBLE';
  }
  throw unsupportedPlot(bubbleChart, `c:bubble3D has the value "${value}"`);
}

function lineChartType(lineChart: Element): string {
  // Markers are on unless some series has `c:marker/c:symbol val="none"`.
  const symbols = seriesMarkerSymbols(lineChart);
  const anyMarkerHidden = symbols.some((symbol) => attributeOrNull(symbol, 'val') === 'none');
  const table = anyMarkerHidden ? LINE_BY_GROUPING : LINE_MARKERS_BY_GROUPING;
  return byGrouping(lineChart, table, 'standard');
}

function radarChartType(radarChart: Element): string {
  const radarStyle = firstChildElement(radarChart, NS.c, 'radarStyle');
  if (radarStyle === null) {
    // python-pptx indexes `xpath("c:radarStyle")[0]`: an IndexError.
    throw unsupportedPlot(radarChart, 'it has no c:radarStyle');
  }
  const style = attributeOrNull(radarStyle, 'val');
  if (style === null) {
    return 'RADAR';
  }
  if (style === 'filled') {
    return 'RADAR_FILLED';
  }
  if (firstMarkerSymbolIsNone(radarChart)) {
    return 'RADAR';
  }
  return 'RADAR_MARKERS';
}

function scatterChartType(scatterChart: Element): string {
  const scatterStyle = firstChildElement(scatterChart, NS.c, 'scatterStyle');
  if (scatterStyle === null) {
    // python-pptx indexes `xpath("c:scatterStyle")[0]`: an IndexError.
    throw unsupportedPlot(scatterChart, 'it has no c:scatterStyle');
  }
  const style = attributeOrNull(scatterStyle, 'val');
  const noMarkers = firstMarkerSymbolIsNone(scatterChart);

  if (style === 'lineMarker') {
    if (anySeriesLineHasNoFill(scatterChart)) {
      return 'XY_SCATTER';
    }
    return noMarkers ? 'XY_SCATTER_LINES_NO_MARKERS' : 'XY_SCATTER_LINES';
  }
  if (style === 'smoothMarker') {
    return noMarkers ? 'XY_SCATTER_SMOOTH_NO_MARKERS' : 'XY_SCATTER_SMOOTH';
  }
  return 'XY_SCATTER';
}

// The plot's `c:grouping/@val` exactly as written, or the plot kind's default
// when the element or the attribute is absent. A value with no name in the
// table is python-pptx's KeyError.
function byGrouping(plot: Element, table: ReadonlyMap<string, string>, defaultGrouping: Grouping): string {
  const groupingElement = firstChildElement(plot, NS.c, 'grouping');
  const grouping = groupingElement === null ? null : attributeOrNull(groupingElement, 'val');
  const effectiveGrouping = grouping ?? defaultGrouping;
  const name = table.get(effectiveGrouping);
  if (name === undefined) {
    throw unsupportedPlot(plot, `grouping "${effectiveGrouping}" has no chart type`);
  }
  return name;
}

// `./c:ser/c:explosion` on any series.
function hasExplodedSeries(plot: Element): boolean {
  return seriesChildren(plot, 'explosion').length > 0;
}

// `c:ser/c:marker/c:symbol`, every series, in document order.
function seriesMarkerSymbols(plot: Element): Element[] {
  return seriesChildren(plot, 'marker').flatMap((marker) => childElements(marker, NS.c, 'symbol'));
}

// Only the first symbol found decides (python-pptx reads `symbols[0]`).
function firstMarkerSymbolIsNone(plot: Element): boolean {
  const firstSymbol = seriesMarkerSymbols(plot)[0];
  return firstSymbol !== undefined && attributeOrNull(firstSymbol, 'val') === 'none';
}

// `c:ser/c:spPr/a:ln/a:noFill` on any series.
function anySeriesLineHasNoFill(scatterChart: Element): boolean {
  const lines = seriesChildren(scatterChart, 'spPr').flatMap((spPr) => childElements(spPr, NS.a, 'ln'));
  return lines.some((line) => childElements(line, NS.a, 'noFill').length > 0);
}

// `c:ser/c:<localName>`: that child of every series, in document order.
function seriesChildren(plot: Element, localName: string): Element[] {
  return childElements(plot, NS.c, 'ser').flatMap((ser) => childElements(ser, NS.c, localName));
}

function attributeOrNull(element: Element, name: string): string | null {
  return element.hasAttribute(name) ? element.getAttribute(name) : null;
}

function unsupportedPlot(plot: Element, reason: string): DeckReadError {
  return new DeckReadError('unsupported_chart', `unsupported chart ${plot.localName}: ${reason}`);
}
